/*
 * Purpose: Binds read-only queries to registered project roots and validated manifests.
 * Used by:
 *   - apps/cli/src/main.cjs
 *   - packages/storage/src/keyword-search.cjs
 *   - packages/storage/src/page-retrieval.cjs
 *   - packages/storage/src/project-catalog.cjs
 *   - tests/engine/keyword-search.test.cjs
 *   - tests/engine/page-retrieval.test.cjs
 *   - tests/engine/project-catalog.test.cjs
 *   - tests/engine/read-only-project-storage.test.cjs
 *   - tests/engine/settings-legacy-compatibility.test.cjs
 *   - tests/integration/agent-query-cli.test.cjs
 */
"use strict";

const { TextDecoder } = require("node:util");
const { createReadOnlyFiles, ReadOnlyStorageError } = require("../../platform-macos/src/read-only-files.cjs");
const { validateStoredSettings, SETTINGS_FILE } = require("./settings-repository.cjs");
const { validateManifest } = require("./safe-page-commit.cjs");
const { validateMigration } = require("./storage-migration-repository.cjs");
const { validateSafeFilesystemRelativePath } = require("../../platform-macos/src/safe-filesystem.cjs");

const APPLICATION_JSON_LIMIT = 4 * 1024 * 1024;
const MANIFEST_LIMIT = 64 * 1024 * 1024;
const MARKDOWN_LIMIT = 16 * 1024 * 1024;
const MANIFEST = ".docnest/manifest.json";
const MIGRATION = "storage-migration.json";
const UUID = /^(?:[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i;
const MESSAGES = Object.freeze({
  INVALID_SETTINGS: "The selected profile contains invalid settings.",
  SETTINGS_NOT_FOUND: "The selected profile has no settings file.",
  INVALID_MANIFEST: "The managed project manifest is invalid or unsupported.",
  MANIFEST_NOT_FOUND: "The registered project has no manifest file.",
  INVALID_IDENTITY: "A stable project or page identity is required.",
  PROJECT_NOT_FOUND: "The project is not registered in the selected profile.",
  STORAGE_NOT_CONFIGURED: "The selected profile has no mirror storage configured.",
  INVALID_MIGRATION: "The selected profile contains invalid storage migration metadata.",
  MIGRATION_PENDING: "A storage move requires desktop recovery before querying mirrors.",
  PAGE_NOT_FOUND: "The page has no committed entry in this project snapshot.",
  MANAGED_FILE_MISSING: "The committed Markdown file is missing.",
  CONTENT_MISMATCH: "Markdown bytes disagree with the committed content hash.",
  INVALID_MARKDOWN: "The committed Markdown is not valid UTF-8.",
});

class ReadOnlyProjectStorageError extends Error {
  constructor(code, retryable = false) {
    super(MESSAGES[code]);
    this.name = "ReadOnlyProjectStorageError";
    this.code = code;
    this.retryable = retryable;
  }
}
function fail(code, retryable = false) { throw new ReadOnlyProjectStorageError(code, retryable); }
function freeze(value) {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
function key(value) { return UUID.test(value) ? value.replace(/-/g, "").toLowerCase() : value; }
function identity(value) {
  if (typeof value !== "string" || !value || value.trim() !== value || value.length > 256
    || value === "." || value === ".." || /[\u0000-\u001f\u007f-\u009f/\\\p{Cs}]/u.test(value)) fail("INVALID_IDENTITY");
  return value;
}
function uniqueIdentities(values) {
  const seen = new Set();
  for (const value of values) {
    identity(value);
    if (seen.has(key(value))) fail("INVALID_IDENTITY");
    seen.add(key(value));
  }
}
function relative(value, markdown = false) {
  try {
    validateSafeFilesystemRelativePath(value);
    if (value.split("/").some((part) => part.toLowerCase() === ".docnest")
      || (markdown && !value.endsWith(".md"))) throw new Error();
  } catch { throw new ReadOnlyStorageError("INVALID_PATH"); }
  return value;
}
function parse(observation, validate, code) {
  try { return validate(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(observation.bytes))); }
  catch { fail(code); }
}
function sameObservation(left, right) {
  return left === null || right === null ? left === right
    : left.sha256 === right.sha256 && JSON.stringify(left.identity) === JSON.stringify(right.identity);
}

// Profile selection is mandatory and belongs to the caller. No default/QA discovery.
// Metadata reads never read Markdown bodies. Only the explicit snapshot capability
// below can retrieve a managed body; no caller-supplied path or hash is accepted.
function createReadOnlyProjectStorage(options) {
  if (!options || typeof options.stateDirectory !== "string") throw new TypeError("An explicit stateDirectory is required.");
  let profilePromise;
  const files = (rootPath) => createReadOnlyFiles({ rootPath, helperExecutable: options.helperExecutable,
    fileSystem: options.fileSystem, safeFilesystemFactory: options.safeFilesystemFactory });
  const profile = () => (profilePromise ??= files(options.stateDirectory));

  async function optional(reader, name) {
    try { return await reader.readFile(name, { maxBytes: APPLICATION_JSON_LIMIT }); }
    catch (error) { if (error.code === "FILE_NOT_FOUND") return null; throw error; }
  }
  async function settings(reader) {
    let observation;
    try { observation = await reader.readFile(SETTINGS_FILE, { maxBytes: APPLICATION_JSON_LIMIT }); }
    catch (error) { if (error.code === "FILE_NOT_FOUND") fail("SETTINGS_NOT_FOUND"); throw error; }
    const value = parse(observation, validateStoredSettings, "INVALID_SETTINGS");
    uniqueIdentities(value.projects.map((project) => project.rootPageId));
    const folders = new Set();
    for (const project of value.projects) {
      relative(project.relativeMirrorFolder);
      const folderKey = project.relativeMirrorFolder.normalize("NFC").toLowerCase();
      if (folders.has(folderKey)) fail("INVALID_SETTINGS");
      folders.add(folderKey);
    }
    return { observation, value: freeze({ schemaVersion: value.schemaVersion, mainFolder: value.mainFolder,
      globallyPaused: value.globallyPaused, projects: value.projects.map((project) => ({ rootPageId: project.rootPageId,
        displayTitle: project.displayTitle, relativeMirrorFolder: project.relativeMirrorFolder, paused: project.paused })) }) };
  }
  async function unchanged(reader, name, original, maxBytes) {
    let current;
    try { current = await reader.readFile(name, { maxBytes }); }
    catch (error) { if (error.code !== "FILE_NOT_FOUND") throw error; current = null; }
    if (!sameObservation(original, current)) throw new ReadOnlyStorageError("SNAPSHOT_CHANGED", true);
  }
  async function retry(operation) {
    for (let attempt = 0; ; attempt++) {
      try { return await operation(); }
      catch (error) { if (error.code !== "SNAPSHOT_CHANGED" || attempt === 1) throw error; }
    }
  }
  async function readSettings() {
    return retry(async () => {
      const reader = await profile(), stored = await settings(reader);
      const assertCurrent = () => unchanged(reader, SETTINGS_FILE, stored.observation, APPLICATION_JSON_LIMIT);
      await assertCurrent();
      return freeze({ stateDirectory: reader.rootPath, settings: stored.value, assertCurrent });
    });
  }

  async function readManifest(projectId) {
    identity(projectId);
    return retry(async () => {
      const reader = await profile(), stored = await settings(reader);
      const project = stored.value.projects.find((item) => key(item.rootPageId) === key(projectId));
      if (!project) fail("PROJECT_NOT_FOUND");
      const migration = await optional(reader, MIGRATION);
      if (migration && parse(migration, validateMigration, "INVALID_MIGRATION").migration !== null) fail("MIGRATION_PENDING", true);
      if (stored.value.mainFolder === null) fail("STORAGE_NOT_CONFIGURED");
      const main = await files(stored.value.mainFolder);
      const mirror = await main.directory(project.relativeMirrorFolder);
      let observed;
      try { observed = await mirror.readFile(MANIFEST, { maxBytes: MANIFEST_LIMIT }); }
      catch (error) { if (error.code === "FILE_NOT_FOUND") fail("MANIFEST_NOT_FOUND", true); throw error; }
      const manifest = parse(observed, validateManifest, "INVALID_MANIFEST");
      uniqueIdentities(manifest.pages.map((entry) => entry.pageId));
      for (const entry of manifest.pages) {
        identity(entry.projectId);
        if (key(entry.projectId) !== key(project.rootPageId)) fail("INVALID_MANIFEST");
        relative(entry.targetRelativePath, true);
      }
      const states = manifest.projects || [];
      if (states.length > 1) fail("INVALID_MANIFEST");
      for (const state of states) {
        identity(state.projectId); identity(state.rootPageId);
        if (key(state.projectId) !== key(project.rootPageId) || key(state.rootPageId) !== key(project.rootPageId)) fail("INVALID_MANIFEST");
        uniqueIdentities(state.authoritativeHierarchy.map((page) => page.pageId));
        for (const page of state.authoritativeHierarchy) if (page.parentPageId !== null) identity(page.parentPageId);
      }
      const pages = [];
      for (const entry of manifest.pages) {
        let file = null;
        try { file = await mirror.inspectFile(entry.targetRelativePath); }
        catch (error) { if (error.code !== "FILE_NOT_FOUND") throw error; }
        pages.push({ projectId: entry.projectId, pageId: entry.pageId, targetRelativePath: entry.targetRelativePath,
          generatedHash: entry.generatedHash, availability: file ? "available" : "missing",
          path: file?.path ?? null, fileIdentity: file?.identity ?? null });
      }
      const state = states[0];
      const projectState = state ? {
        projectId: state.projectId, rootPageId: state.rootPageId,
        authoritativeHierarchy: state.authoritativeHierarchy.map((page) => ({ ...page })),
        lastSuccessfulSyncAt: state.lastSuccessfulSyncAt ?? null,
        lastFullReconciliationAt: state.lastFullReconciliationAt ?? null,
        lastHierarchyDiscovery: state.lastHierarchyDiscovery ? { ...state.lastHierarchyDiscovery } : null,
        fullReconciliationGeneration: state.fullReconciliationGeneration ?? 0,
      } : null;
      // Reject incomplete or inconsistent input at this boundary, before later operations can
      // mistake it for trusted evidence.
      async function assertCurrent() {
        await unchanged(reader, SETTINGS_FILE, stored.observation, APPLICATION_JSON_LIMIT);
        await unchanged(reader, MIGRATION, migration, APPLICATION_JSON_LIMIT);
        await unchanged(mirror, MANIFEST, observed, MANIFEST_LIMIT);
        for (const page of pages) {
          let current = null;
          try { current = await mirror.inspectFile(page.targetRelativePath); }
          catch (error) { if (error.code !== "FILE_NOT_FOUND") throw error; }
          if (JSON.stringify(current?.identity ?? null) !== JSON.stringify(page.fileIdentity)) {
            throw new ReadOnlyStorageError("SNAPSHOT_CHANGED", true);
          }
        }
        // Guard the configuration again after inspecting page paths: a storage move
        // may begin while a large manifest is being checked.
        await unchanged(mirror, MANIFEST, observed, MANIFEST_LIMIT);
        await unchanged(reader, SETTINGS_FILE, stored.observation, APPLICATION_JSON_LIMIT);
        await unchanged(reader, MIGRATION, migration, APPLICATION_JSON_LIMIT);
        await reader.assertCurrent();
        await mirror.assertCurrent();
      }
      async function readManagedMarkdown(pageId) {
        identity(pageId);
        const page = pages.find((entry) => key(entry.pageId) === key(pageId));
        await assertCurrent();
        if (!page) fail("PAGE_NOT_FOUND");
        return readManagedPage(page, assertCurrent);
      }
      async function readManagedPage(page, guard) {
        if (page.availability === "missing") {
          await guard();
          fail("MANAGED_FILE_MISSING", true);
        }
        let observation;
        try { observation = await mirror.readFile(page.targetRelativePath, { maxBytes: MARKDOWN_LIMIT }); }
        catch (error) {
          // In particular, disappearance of an originally available file is stale
          // evidence, never a newly authoritative missing-file observation.
          await guard();
          if (error.code === "FILE_NOT_FOUND") throw new ReadOnlyStorageError("SNAPSHOT_CHANGED", true);
          throw error;
        }
        if (JSON.stringify(observation.identity) !== JSON.stringify(page.fileIdentity)) {
          throw new ReadOnlyStorageError("SNAPSHOT_CHANGED", true);
        }
        let content, problem;
        if (observation.sha256 !== page.generatedHash) problem = "CONTENT_MISMATCH";
        else {
          try { content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(observation.bytes); }
          catch { problem = "INVALID_MARKDOWN"; }
        }
        // A changed snapshot takes precedence over a stable hash/encoding error.
        await guard();
        if (problem) fail(problem);
        return freeze({ pageId: page.pageId, path: observation.path, relativePath: page.targetRelativePath,
          content, contentHash: observation.sha256, byteLength: observation.bytes.length });
      }
      // Internal sequential scan: callback observations are provisional until this
      // promise resolves. No unguarded reader escapes. Full original evidence is
      // checked on success AND failure, including skipped/nonmatching pages.
      // Single-page retrieval above retains its pre/post whole-project guards.
      async function scanManagedMarkdown({ beforeRead, onRead, onError }) {
        if ([beforeRead, onRead, onError].some((callback) => typeof callback !== "function")) {
          throw new TypeError("Sequential scan callbacks are required.");
        }
        const ordered = [...pages].sort((a, b) => Buffer.compare(Buffer.from(key(a.pageId)), Buffer.from(key(b.pageId))));
        try {
          await assertCurrent();
          for (const page of ordered) {
            if (await beforeRead(page) === false) continue;
            let read;
            try { read = await readManagedPage(page, async () => {}); }
            catch (error) { await onError(page, error); continue; }
            await onRead(page, read);
          }
        } finally {
          // Configuration/membership changes supersede local read/callback errors.
          await assertCurrent();
        }
      }
      await assertCurrent();
      return freeze({ stateDirectory: reader.rootPath, settings: stored.value, project, mirrorRoot: mirror.rootPath,
        manifest: { version: manifest.version, pages, projectState }, assertCurrent, readManagedMarkdown, scanManagedMarkdown });
    });
  }

  return Object.freeze({ readSettings, readManifest });
}

module.exports = { createReadOnlyProjectStorage, ReadOnlyProjectStorageError, APPLICATION_JSON_LIMIT, MANIFEST_LIMIT, MARKDOWN_LIMIT };
