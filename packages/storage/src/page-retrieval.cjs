/*
 * Purpose: Retrieves a managed page or its path using validated project identity and read-only snapshots.
 * Used by:
 *   - apps/cli/src/main.cjs
 *   - tests/engine/page-retrieval.test.cjs
 *   - tests/integration/agent-query-cli.test.cjs
 */
"use strict";

const path = require("node:path");
const { key, isManagedRead, pageMetadata } = require("./managed-page-metadata.cjs");
const { createProjectCatalog } = require("./project-catalog.cjs");
const { ReadOnlyProjectStorageError } = require("./read-only-project-storage.cjs");
const { ReadOnlyStorageError } = require("../../platform-macos/src/read-only-files.cjs");

const UUID = /^(?:[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i;
const STORAGE_CODES = new Set(["INVALID_PATH", "ROOT_UNAVAILABLE", "FILE_NOT_FOUND", "UNSAFE_PATH",
  "READ_FAILED", "INSPECTION_UNAVAILABLE", "SNAPSHOT_CHANGED", "RESOURCE_LIMIT"]);
const PROJECT_CODES = new Set(["INVALID_SETTINGS", "SETTINGS_NOT_FOUND", "INVALID_MANIFEST",
  "MANIFEST_NOT_FOUND", "INVALID_IDENTITY", "PROJECT_NOT_FOUND", "STORAGE_NOT_CONFIGURED",
  "INVALID_MIGRATION", "MIGRATION_PENDING", "PAGE_NOT_FOUND", "MANAGED_FILE_MISSING",
  "CONTENT_MISMATCH", "INVALID_MARKDOWN"]);
const LOCAL_CODES = new Set(["INVALID_MANIFEST", "MANIFEST_NOT_FOUND", "INVALID_IDENTITY",
  "INVALID_PATH", "UNSAFE_PATH", "ROOT_UNAVAILABLE", "READ_FAILED", "INSPECTION_UNAVAILABLE", "RESOURCE_LIMIT"]);
const MESSAGES = Object.freeze({
  INVALID_PAGE_ID: "A complete Notion page ID is required.",
  PAGE_NOT_FOUND: "The page is absent from the inspected committed scope.",
  PAGE_NOT_SYNCED: "The page is known locally but has no committed Markdown output.",
  AMBIGUOUS_PAGE: "The page is committed in multiple registered projects. Select a project.",
  INCOMPLETE_PAGE_LOOKUP: "Unreadable project metadata prevents a complete page lookup.",
  PAGE_RETRIEVAL_FAILED: "The page could not be retrieved safely.",
});

function freeze(value) {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
class PageRetrievalError extends Error {
  constructor(code, retryable = false, details) {
    super(MESSAGES[code] || MESSAGES.PAGE_RETRIEVAL_FAILED);
    this.name = "PageRetrievalError";
    this.code = Object.hasOwn(MESSAGES, code) ? code : "PAGE_RETRIEVAL_FAILED";
    this.retryable = retryable;
    if (details !== undefined) this.details = freeze(details);
  }
}
function safeError(error) {
  if (error instanceof ReadOnlyStorageError && STORAGE_CODES.has(error.code)) {
    return new ReadOnlyStorageError(error.code, error.retryable === true);
  }
  if (error instanceof ReadOnlyProjectStorageError && PROJECT_CODES.has(error.code)) {
    return new ReadOnlyProjectStorageError(error.code, error.retryable === true);
  }
  return new PageRetrievalError("PAGE_RETRIEVAL_FAILED");
}
function requireResult(condition) { if (!condition) throw new PageRetrievalError("PAGE_RETRIEVAL_FAILED"); }
function changed() { throw new ReadOnlyStorageError("SNAPSHOT_CHANGED", true); }
function choice(snapshot) { return { projectId: snapshot.project.rootPageId, name: snapshot.project.displayTitle }; }

function validateSnapshot(snapshot) {
  requireResult(snapshot && typeof snapshot.stateDirectory === "string" && path.isAbsolute(snapshot.stateDirectory)
    && typeof snapshot.assertCurrent === "function" && typeof snapshot.readManagedMarkdown === "function"
    && snapshot.settings?.schemaVersion === 1 && Array.isArray(snapshot.settings.projects)
    && typeof snapshot.project?.rootPageId === "string" && typeof snapshot.project.displayTitle === "string"
    && snapshot.manifest?.version === 1 && Array.isArray(snapshot.manifest.pages));
  for (const entry of snapshot.manifest.pages) {
    requireResult(entry && typeof entry.pageId === "string" && typeof entry.targetRelativePath === "string"
      && typeof entry.generatedHash === "string" && key(entry.projectId) === key(snapshot.project.rootPageId));
  }
}
// Trusted composition with the same explicitly selected CLI-01A reader as CLI-01B.
// No filesystem access, profile/helper discovery, body scan, cache or retry loop.
function createPageRetrieval({ storage } = {}) {
  if (typeof storage?.readSettings !== "function" || typeof storage?.readManifest !== "function") {
    throw new TypeError("A read-only project storage dependency is required.");
  }
  const catalog = createProjectCatalog({ storage });

  async function retrievePage({ pageId, projectId, mode = "content" } = {}) {
    if (typeof pageId !== "string" || pageId.trim() !== pageId || !UUID.test(pageId)) throw new PageRetrievalError("INVALID_PAGE_ID");
    if (mode !== "content" && mode !== "path") throw new TypeError("Page retrieval mode must be content or path.");
    const requestedId = key(pageId), snapshots = [], blockedProjects = [];
    let registry;
    try {
      if (projectId !== undefined) {
        const snapshot = await storage.readManifest(projectId);
        validateSnapshot(snapshot);
        requireResult(key(snapshot.project.rootPageId) === key(projectId));
        snapshots.push(snapshot);
      } else {
        registry = await catalog.listProjects();
        let settingsKey;
        const membership = registry.data.projects.map((row) => ({ projectId: row.projectId, name: row.name }));
        for (const row of registry.data.projects) {
          let snapshot;
          try { snapshot = await storage.readManifest(row.projectId); }
          catch (error) {
            const safe = safeError(error);
            await registry.assertCurrent();
            if (safe.code === "PROJECT_NOT_FOUND") changed();
            if (!LOCAL_CODES.has(safe.code)) throw safe;
            blockedProjects.push({ projectId: row.projectId, code: safe.code, retryable: safe.retryable });
            continue;
          }
          validateSnapshot(snapshot);
          requireResult(snapshot.stateDirectory === registry.stateDirectory);
          const currentSettings = JSON.stringify(snapshot.settings);
          if (settingsKey !== undefined && currentSettings !== settingsKey) changed();
          settingsKey = currentSettings;
          const projects = snapshot.settings.projects.map((project) => ({ projectId: project.rootPageId, name: project.displayTitle }))
            .sort((a, b) => Buffer.compare(Buffer.from(a.projectId), Buffer.from(b.projectId)));
          if (JSON.stringify(projects) !== JSON.stringify(membership)
            || snapshot.project.rootPageId !== row.projectId || snapshot.project.displayTitle !== row.name) changed();
          snapshots.push(snapshot);
        }
        await registry.assertCurrent();
      }
    } catch (error) { throw safeError(error); }

    async function assertCurrent() {
      try {
        if (registry) await registry.assertCurrent();
        for (const snapshot of snapshots) await snapshot.assertCurrent();
        if (registry) await registry.assertCurrent();
      } catch (error) { throw safeError(error); }
    }
    const matches = [], hierarchy = [];
    try {
      for (const snapshot of snapshots) {
        const entry = snapshot.manifest.pages.find((page) => key(page.pageId) === requestedId);
        if (entry) matches.push({ snapshot, entry });
        else if (snapshot.manifest.projectState?.authoritativeHierarchy.some((page) => key(page.pageId) === requestedId)) {
          hierarchy.push(choice(snapshot));
        }
      }
    } catch (error) { throw safeError(error); }
    await assertCurrent();
    if (matches.length > 1) throw new PageRetrievalError("AMBIGUOUS_PAGE", false, {
      candidates: matches.map(({ snapshot }) => choice(snapshot)), matchesComplete: blockedProjects.length === 0 });
    if (blockedProjects.length) throw new PageRetrievalError("INCOMPLETE_PAGE_LOOKUP",
      blockedProjects.every((project) => project.retryable), { blockedProjects });
    if (!matches.length) throw new PageRetrievalError(hierarchy.length ? "PAGE_NOT_SYNCED" : "PAGE_NOT_FOUND",
      false, hierarchy.length ? { projects: hierarchy } : undefined);

    const { snapshot, entry } = matches[0];
    let page;
    try {
      const read = await snapshot.readManagedMarkdown(entry.pageId);
      requireResult(isManagedRead(read, entry));
      page = { ...pageMetadata(read, snapshot, entry), content: mode === "path" ? null : read.content };
    } catch (error) {
      await assertCurrent();
      throw safeError(error);
    }
    await assertCurrent();
    // A path is an observed location, not a capability for a later unguarded read.
    return freeze({ stateDirectory: snapshot.stateDirectory, data: { page }, assertCurrent });
  }
  return Object.freeze({ retrievePage });
}

module.exports = { createPageRetrieval, PageRetrievalError };
