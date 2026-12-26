/*
 * Purpose: Lists registered local projects through read-only, anchored storage observations.
 * Used by:
 *   - apps/cli/src/main.cjs
 *   - packages/storage/src/keyword-search.cjs
 *   - packages/storage/src/page-retrieval.cjs
 *   - tests/engine/project-catalog.test.cjs
 *   - tests/integration/agent-query-cli.test.cjs
 */
"use strict";

const { isAbsolute } = require("node:path");
const { ReadOnlyProjectStorageError } = require("./read-only-project-storage.cjs");
const { ReadOnlyStorageError } = require("../../platform-macos/src/read-only-files.cjs");

const PROJECT_ERRORS = Object.freeze({
  MANIFEST_NOT_FOUND: "missing_manifest",
  STORAGE_NOT_CONFIGURED: "not_configured",
  MIGRATION_PENDING: "migration_pending",
  INVALID_MANIFEST: "invalid",
  INVALID_IDENTITY: "invalid",
  INVALID_MIGRATION: "invalid",
  UNSAFE_PATH: "unsafe",
  INVALID_PATH: "unsafe",
  ROOT_UNAVAILABLE: "unavailable",
  READ_FAILED: "unavailable",
  INSPECTION_UNAVAILABLE: "unavailable",
  RESOURCE_LIMIT: "unavailable",
});
const STORAGE_CODES = new Set(["INVALID_PATH", "ROOT_UNAVAILABLE", "FILE_NOT_FOUND", "UNSAFE_PATH",
  "READ_FAILED", "INSPECTION_UNAVAILABLE", "SNAPSHOT_CHANGED", "RESOURCE_LIMIT"]);
const PROJECT_CODES = new Set(["INVALID_SETTINGS", "SETTINGS_NOT_FOUND", "INVALID_MANIFEST",
  "MANIFEST_NOT_FOUND", "INVALID_IDENTITY", "PROJECT_NOT_FOUND", "STORAGE_NOT_CONFIGURED",
  "INVALID_MIGRATION", "MIGRATION_PENDING"]);

class ProjectCatalogError extends Error {
  constructor() {
    super("The project catalog could not be read safely.");
    this.name = "ProjectCatalogError";
    this.code = "PROJECT_CATALOG_FAILED";
    this.retryable = false;
  }
}

// Reconstruct known errors: never copy a dependency's message, cause or properties.
function safeError(error) {
  if (error instanceof ReadOnlyStorageError && STORAGE_CODES.has(error.code)) {
    return new ReadOnlyStorageError(error.code, error.retryable === true);
  }
  if (error instanceof ReadOnlyProjectStorageError && PROJECT_CODES.has(error.code)) {
    return new ReadOnlyProjectStorageError(error.code, error.retryable === true);
  }
  return new ProjectCatalogError();
}
function requireResult(condition) { if (!condition) throw new ProjectCatalogError(); }
function changed() { throw new ReadOnlyStorageError("SNAPSHOT_CHANGED", true); }
function freeze(value) {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
function ordinal(left, right) { return Buffer.compare(Buffer.from(left.rootPageId), Buffer.from(right.rootPageId)); }
function timestamp(state) {
  const value = state?.lastSuccessfulSyncAt;
  if (value == null) return { lastSuccessfulSyncAt: null, lastSuccessfulSyncStatus: "not_recorded" };
  requireResult(typeof value === "string" && value.length > 0);
  const recorded = Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
  return { lastSuccessfulSyncAt: recorded ? value : null, lastSuccessfulSyncStatus: recorded ? "recorded" : "invalid" };
}
function validateAnchor(anchor) {
  requireResult(anchor && typeof anchor.stateDirectory === "string" && isAbsolute(anchor.stateDirectory)
    && typeof anchor.assertCurrent === "function" && anchor.settings?.schemaVersion === 1
    && Array.isArray(anchor.settings.projects));
  for (const project of anchor.settings.projects) {
    requireResult(project && typeof project.rootPageId === "string" && project.rootPageId.length > 0
      && typeof project.displayTitle === "string" && project.displayTitle.length > 0);
  }
}
function validateManifest(snapshot, anchor, project, settingsKey) {
  requireResult(snapshot && snapshot.stateDirectory === anchor.stateDirectory
    && typeof snapshot.assertCurrent === "function" && snapshot.settings);
  if (JSON.stringify(snapshot.settings) !== settingsKey) changed();
  requireResult(snapshot.project?.rootPageId === project.rootPageId
    && typeof snapshot.mirrorRoot === "string" && isAbsolute(snapshot.mirrorRoot)
    && snapshot.manifest?.version === 1 && Array.isArray(snapshot.manifest.pages)
    && (snapshot.manifest.projectState === null || typeof snapshot.manifest.projectState === "object"));
  for (const page of snapshot.manifest.pages) {
    requireResult(page && (page.availability === "available" || page.availability === "missing"));
  }
}

// storage is CLI-01A's trusted, explicitly selected profile reader. The catalog
// owns no filesystem access, profile discovery, recovery, cache or retry loop.
function createProjectCatalog({ storage } = {}) {
  if (typeof storage?.readSettings !== "function" || typeof storage?.readManifest !== "function") {
    throw new TypeError("A read-only project storage dependency is required.");
  }

  async function listProjects() {
    try {
      const anchor = await storage.readSettings();
      validateAnchor(anchor);
      const settingsKey = JSON.stringify(anchor.settings);
      const snapshots = [], projects = [];
      for (const project of [...anchor.settings.projects].sort(ordinal)) {
        let snapshot;
        try { snapshot = await storage.readManifest(project.rootPageId); }
        catch (error) {
          const safe = safeError(error);
          if (safe.code === "PROJECT_NOT_FOUND") {
            await anchor.assertCurrent();
            changed();
          }
          if (!Object.hasOwn(PROJECT_ERRORS, safe.code)) throw safe;
          // A local failure must not hide a changed/invalid registry or profile.
          await anchor.assertCurrent();
          projects.push({ projectId: project.rootPageId, name: project.displayTitle,
            mirrorPath: null, lastSuccessfulSyncAt: null, lastSuccessfulSyncStatus: "unavailable",
            availability: { status: PROJECT_ERRORS[safe.code], code: safe.code, retryable: safe.retryable } });
          continue;
        }
        validateManifest(snapshot, anchor, project, settingsKey);
        const incomplete = snapshot.manifest.pages.some((page) => page.availability === "missing");
        projects.push({ projectId: project.rootPageId, name: project.displayTitle, mirrorPath: snapshot.mirrorRoot,
          ...timestamp(snapshot.manifest.projectState), availability: incomplete
            ? { status: "incomplete", code: "MANAGED_FILES_MISSING", retryable: true }
            : { status: "available", code: null, retryable: false } });
        snapshots.push(snapshot);
      }
      async function assertCurrent() {
        try {
          await anchor.assertCurrent();
          for (const snapshot of snapshots) await snapshot.assertCurrent();
          await anchor.assertCurrent();
        } catch (error) { throw safeError(error); }
      }
      await assertCurrent();
      // Failed observations have no successful snapshot/path to revalidate.
      // Availability describes the observation, not an enduring guarantee.
      return freeze({ stateDirectory: anchor.stateDirectory, data: { projects }, assertCurrent });
    } catch (error) { throw safeError(error); }
  }

  return Object.freeze({ listProjects });
}

module.exports = { createProjectCatalog, ProjectCatalogError };
