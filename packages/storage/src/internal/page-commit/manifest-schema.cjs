/*
 * Purpose: Validates manifest structure and ownership-related records before publication or inspection.
 * Used by:
 *   - packages/storage/src/internal/page-commit/candidate-schema.cjs
 *   - packages/storage/src/internal/page-commit/shared.cjs
 */
"use strict";
const {
  assetPathKey,
  validatePersistedSourceMap,
  createProjectHierarchy,
  HASH_PATTERN,
  CONFLICT_STATES,
  MANIFEST_ASSET_KEYS,
  CONFLICT_ASSET_KEYS,
  SafePageCommitError,
  normalizeRelativePath,
} = require("./primitives.cjs");


function emptyManifest() {
  return { version: 1, pages: [], projects: [] };
}


function validateOptionalTimestamp(value, name) {
  if (value !== null && (typeof value !== "string" || value.length === 0)) {
    throw new SafePageCommitError("INVALID_MANIFEST", `${name} is invalid.`);
  }
}


// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function validateProjectState(project) {
  const allowedKeys = new Set([
    "projectId",
    "rootPageId",
    "authoritativeHierarchy",
    "content",
    "lastSuccessfulSyncAt",
    "lastHierarchyDiscovery",
    "lastFullReconciliationAt",
    "fullReconciliationGeneration",
  ]);
  if (!project || typeof project !== "object" || Array.isArray(project)
    || Object.keys(project).some((key) => !allowedKeys.has(key))
    || typeof project.projectId !== "string" || !project.projectId
    || typeof project.rootPageId !== "string" || !project.rootPageId
    || !Array.isArray(project.authoritativeHierarchy)
    || !Array.isArray(project.content)
    || !Number.isInteger(project.fullReconciliationGeneration ?? 0)
    || (project.fullReconciliationGeneration ?? 0) < 0) {
    throw new SafePageCommitError("INVALID_MANIFEST", "A project reconciliation entry is invalid.");
  }
  validateOptionalTimestamp(project.lastSuccessfulSyncAt ?? null, "lastSuccessfulSyncAt");
  validateOptionalTimestamp(project.lastFullReconciliationAt ?? null, "lastFullReconciliationAt");
  if (project.lastHierarchyDiscovery !== null && project.lastHierarchyDiscovery !== undefined) {
    const evidence = project.lastHierarchyDiscovery;
    if (!evidence || typeof evidence !== "object" || Array.isArray(evidence)
      || Object.keys(evidence).some((key) => key !== "completedAt" && key !== "complete" && key !== "successfulCompletedAt")
      || typeof evidence.completedAt !== "string" || !evidence.completedAt
      || typeof evidence.complete !== "boolean") {
      throw new SafePageCommitError("INVALID_MANIFEST", "Hierarchy discovery evidence is invalid.");
    }
    validateOptionalTimestamp(evidence.successfulCompletedAt ?? null, "successfulCompletedAt");
  }

  const hierarchyIds = new Set();
  for (const page of project.authoritativeHierarchy) {
    if (!page || typeof page !== "object" || Array.isArray(page)
      || Object.keys(page).some((key) => !["pageId", "parentPageId", "title"].includes(key))
      || typeof page.pageId !== "string" || !page.pageId
      || (page.parentPageId !== null
        && (typeof page.parentPageId !== "string" || !page.parentPageId))
      || typeof page.title !== "string"
      || hierarchyIds.has(page.pageId)) {
      throw new SafePageCommitError("INVALID_MANIFEST", "Project hierarchy state is invalid.");
    }
    hierarchyIds.add(page.pageId);
  }
  if (project.authoritativeHierarchy.length > 0) {
    try {
      const hierarchy = createProjectHierarchy({ pages: project.authoritativeHierarchy });
      if (hierarchy.rootPageId !== project.rootPageId) throw new Error("root mismatch");
    } catch (error) {
      throw new SafePageCommitError(
        "INVALID_MANIFEST",
        "Project hierarchy state is invalid.",
        { cause: error },
      );
    }
  }

  const contentIds = new Set();
  for (const page of project.content) {
    if (!page || typeof page !== "object" || Array.isArray(page)
      || Object.keys(page).some((key) => !["pageId", "revision", "pageReferenceIds"].includes(key))
      || typeof page.pageId !== "string" || !page.pageId
      || (page.revision !== null && (typeof page.revision !== "string" || !page.revision))
      || !Array.isArray(page.pageReferenceIds)
      || page.pageReferenceIds.some((value) => typeof value !== "string" || !value)
      || new Set(page.pageReferenceIds).size !== page.pageReferenceIds.length
      || contentIds.has(page.pageId)) {
      throw new SafePageCommitError("INVALID_MANIFEST", "Project content state is invalid.");
    }
    contentIds.add(page.pageId);
  }
}


// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function validateManifest(value) {
  if (!value || value.version !== 1 || !Array.isArray(value.pages)) {
    throw new SafePageCommitError("INVALID_MANIFEST", "The committed manifest is invalid.");
  }
  if (Object.keys(value).some((key) => !["version", "pages", "projects"].includes(key))) {
    throw new SafePageCommitError("INVALID_MANIFEST", "The committed manifest has unsupported metadata.");
  }

  const identities = new Set();
  const managedPaths = new Set();
  const allowedEntryKeys = new Set([
    "projectId",
    "pageId",
    "ownershipId",
    "targetRelativePath",
    "generatedHash",
    "sourceMap",
    "assets",
    "conflict",
  ]);
  for (const entry of value.pages) {
    if (!entry || typeof entry !== "object"
      || typeof entry.projectId !== "string" || !entry.projectId
      || typeof entry.pageId !== "string" || !entry.pageId
      || (entry.ownershipId !== undefined
        && (typeof entry.ownershipId !== "string" || !entry.ownershipId))
      || typeof entry.targetRelativePath !== "string" || !entry.targetRelativePath
      || !HASH_PATTERN.test(entry.generatedHash || "")) {
      throw new SafePageCommitError("INVALID_MANIFEST", "The committed manifest contains an invalid page entry.");
    }
    if (Object.keys(entry).some((key) => !allowedEntryKeys.has(key))) {
      throw new SafePageCommitError("INVALID_MANIFEST", "A committed page entry contains unsupported metadata.");
    }
    normalizeRelativePath(entry.targetRelativePath);
    const pagePathKey = assetPathKey(entry.targetRelativePath);
    if (managedPaths.has(pagePathKey)) {
      throw new SafePageCommitError("INVALID_MANIFEST", "Committed managed paths must be unique.");
    }
    managedPaths.add(pagePathKey);
    if (entry.sourceMap !== undefined) {
      try {
        validatePersistedSourceMap(entry.sourceMap);
      } catch (error) {
        throw new SafePageCommitError("INVALID_MANIFEST", "A committed source map is invalid.", { cause: error });
      }
      if (entry.sourceMap.notionPageId !== entry.pageId
        || entry.sourceMap.markdownHash !== entry.generatedHash) {
        throw new SafePageCommitError("INVALID_MANIFEST", "A committed source map does not match its page entry.");
      }
    }
    if (entry.assets !== undefined) {
      if (!Array.isArray(entry.assets)) {
        throw new SafePageCommitError("INVALID_MANIFEST", "A committed asset list is invalid.");
      }
      const assetPaths = new Set();
      const requiredReferences = new Set();
      for (const asset of entry.assets) {
        if (!asset || typeof asset !== "object"
          || Object.keys(asset).some((key) => !MANIFEST_ASSET_KEYS.has(key))
          || Object.keys(asset).length !== MANIFEST_ASSET_KEYS.size
          || typeof asset.referenceId !== "string" || !asset.referenceId
          || typeof asset.sourceBlockId !== "string" || !asset.sourceBlockId
          || typeof asset.targetRelativePath !== "string" || !asset.targetRelativePath
          || !HASH_PATTERN.test(asset.contentHash || "")
          || typeof asset.required !== "boolean") {
          throw new SafePageCommitError("INVALID_MANIFEST", "A committed asset entry is invalid.");
        }
        const assetPath = normalizeRelativePath(asset.targetRelativePath);
        const pathKey = assetPath.normalize("NFC").toLocaleLowerCase("en-US");
        if (assetPaths.has(pathKey)) {
          throw new SafePageCommitError("INVALID_MANIFEST", "Committed asset paths must be unique.");
        }
        if (managedPaths.has(pathKey)) {
          throw new SafePageCommitError("INVALID_MANIFEST", "Committed managed paths must be unique.");
        }
        if (asset.required && requiredReferences.has(asset.referenceId)) {
          throw new SafePageCommitError("INVALID_MANIFEST", "Required asset identities must be unique.");
        }
        assetPaths.add(pathKey);
        managedPaths.add(pathKey);
        if (asset.required) requiredReferences.add(asset.referenceId);
      }
    }
    if (entry.conflict !== undefined) validateConflictState(entry.conflict, entry);
    const identity = JSON.stringify([entry.projectId, entry.pageId]);
    if (identities.has(identity)) {
      throw new SafePageCommitError("INVALID_MANIFEST", "The committed manifest contains a duplicate page entry.");
    }
    identities.add(identity);
  }
  if (value.projects !== undefined) {
    if (!Array.isArray(value.projects)) {
      throw new SafePageCommitError("INVALID_MANIFEST", "Project reconciliation state is invalid.");
    }
    const projectIds = new Set();
    for (const project of value.projects) {
      validateProjectState(project);
      if (projectIds.has(project.projectId)) {
        throw new SafePageCommitError("INVALID_MANIFEST", "Project reconciliation identities must be unique.");
      }
      projectIds.add(project.projectId);
      const committedIds = new Set(value.pages
        .filter((page) => page.projectId === project.projectId)
        .map((page) => page.pageId));
      if (project.content.some((page) => !committedIds.has(page.pageId))) {
        throw new SafePageCommitError(
          "INVALID_MANIFEST",
          "Project content state must describe committed page output.",
        );
      }
    }
  }
  return value;
}


function validateObservedHash(value, name) {
  if (value !== null && !HASH_PATTERN.test(value || "")) {
    throw new SafePageCommitError("INVALID_MANIFEST", `${name} is invalid.`);
  }
}


// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function validateConflictState(conflict, entry) {
  const allowedKeys = new Set([
    "state",
    "ownershipId",
    "generatedHash",
    "observedLocalHash",
    "observedAssets",
  ]);
  if (!conflict || typeof conflict !== "object" || Array.isArray(conflict)
    || Object.keys(conflict).some((key) => !allowedKeys.has(key))
    || Object.keys(conflict).length !== allowedKeys.size
    || !CONFLICT_STATES.has(conflict.state)
    || typeof conflict.ownershipId !== "string" || !conflict.ownershipId
    || !HASH_PATTERN.test(conflict.generatedHash || "")
    || !Array.isArray(conflict.observedAssets)
    || conflict.ownershipId !== entry.ownershipId
    || conflict.generatedHash !== entry.generatedHash) {
    throw new SafePageCommitError("INVALID_MANIFEST", "A committed conflict state is invalid.");
  }
  validateObservedHash(conflict.observedLocalHash, "conflict.observedLocalHash");
  const expectedAssets = new Map(manifestAssets(entry).map((asset) => [
    JSON.stringify([asset.referenceId, normalizeRelativePath(asset.targetRelativePath)]),
    asset,
  ]));
  const observed = new Set();
  for (const asset of conflict.observedAssets) {
    if (!asset || typeof asset !== "object" || Array.isArray(asset)
      || Object.keys(asset).some((key) => !CONFLICT_ASSET_KEYS.has(key))
      || Object.keys(asset).length !== CONFLICT_ASSET_KEYS.size
      || typeof asset.referenceId !== "string" || !asset.referenceId
      || typeof asset.targetRelativePath !== "string" || !asset.targetRelativePath) {
      throw new SafePageCommitError("INVALID_MANIFEST", "A committed conflict asset state is invalid.");
    }
    validateObservedHash(asset.observedLocalHash, "conflict asset observedLocalHash");
    const key = JSON.stringify([
      asset.referenceId,
      normalizeRelativePath(asset.targetRelativePath),
    ]);
    if (!expectedAssets.has(key) || observed.has(key)) {
      throw new SafePageCommitError("INVALID_MANIFEST", "A committed conflict asset state is invalid.");
    }
    observed.add(key);
  }
  if (observed.size !== expectedAssets.size) {
    throw new SafePageCommitError("INVALID_MANIFEST", "A committed conflict asset snapshot is incomplete.");
  }
}


function manifestAssets(entry) {
  return Array.isArray(entry?.assets) ? entry.assets : [];
}


function findEntry(manifest, projectId, pageId) {
  return manifest.pages.find((entry) => entry.projectId === projectId && entry.pageId === pageId) || null;
}


function conflictIdentityMatches(actual, expected) {
  return actual !== undefined && JSON.stringify(actual) === JSON.stringify(expected);
}


function withEntry(manifest, nextEntry) {
  return {
    ...manifest,
    version: 1,
    pages: [
      ...manifest.pages.filter((entry) =>
        entry.projectId !== nextEntry.projectId || entry.pageId !== nextEntry.pageId),
      nextEntry,
    ],
  };
}


function withoutEntryAndContent(manifest, projectId, pageId) {
  return {
    ...manifest,
    pages: manifest.pages.filter((entry) =>
      entry.projectId !== projectId || entry.pageId !== pageId),
    projects: (manifest.projects || []).map((project) => project.projectId === projectId
      ? { ...project, content: project.content.filter((page) => page.pageId !== pageId) }
      : project),
  };
}
module.exports = {
  emptyManifest,
  validateOptionalTimestamp,
  validateProjectState,
  validateManifest,
  validateObservedHash,
  validateConflictState,
  manifestAssets,
  findEntry,
  conflictIdentityMatches,
  withEntry,
  withoutEntryAndContent,
};
