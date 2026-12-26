/*
 * Purpose: Defines shared constants, errors, and contained-path/evidence primitives used by the schema layers.
 * Used by:
 *   - packages/storage/src/internal/page-commit/candidate-schema.cjs
 *   - packages/storage/src/internal/page-commit/manifest-schema.cjs
 *   - packages/storage/src/internal/page-commit/shared.cjs
 */
"use strict";
const { withJournalReadCache } = require("../../journal-read-cache.cjs");

const fs = require("node:fs/promises");

const path = require("node:path");

const { createHash, randomUUID } = require("node:crypto");

const {
  validatePersistedSourceMap,
  validateSourceMapForMarkdown,
} = require("../../../../sync-core/src/source-map.cjs");

const { validateAssetPlan } = require("../../../../sync-core/src/asset-planner.cjs");

const { createAssetCandidate } = require("../../../../sync-core/src/asset-candidate.cjs");

const { createProjectHierarchy } = require("../../../../sync-core/src/hierarchy-path-planner.cjs");


const STATE_DIRECTORY = ".docnest";

const MANIFEST_FILE = "manifest.json";

const INTENT_FILE = "page-commit-intent.json";

const LOCK_FILE = "page-commit.lock";

const RUN_LOCK_FILE = "sync-run.lock";

const HASH_PATTERN = /^[a-f0-9]{64}$/;

const CONFLICT_STATES = new Set(["unresolved", "keep_local"]);

const MANIFEST_ASSET_KEYS = new Set([
  "referenceId",
  "sourceBlockId",
  "targetRelativePath",
  "contentHash",
  "required",
]);

const CONFLICT_ASSET_KEYS = new Set([
  "referenceId",
  "targetRelativePath",
  "observedLocalHash",
]);

const LEGACY_UNSAFE_STORAGE_MUTATION_TEST_TOKEN = Symbol("legacy unsafe storage mutation test token");


class SafePageCommitError extends Error {
  constructor(code, message, options = {}) {
    super(message, options);
    this.name = "SafePageCommitError";
    this.code = code;
  }
}


function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}


function isMissing(error) {
  return error?.code === "ENOENT";
}


function normalizeRelativePath(relativePath, options = {}) {
  if (typeof relativePath !== "string" || relativePath.length === 0) {
    throw new SafePageCommitError("INVALID_CANDIDATE", "The target path is required.");
  }
  if (relativePath.includes("\0") || path.isAbsolute(relativePath)) {
    throw new SafePageCommitError("UNSAFE_PATH", "The target path must be relative and contained.");
  }

  const normalized = path.normalize(relativePath);
  if (normalized === "." || normalized === ".." || normalized.startsWith(`..${path.sep}`)) {
    throw new SafePageCommitError("UNSAFE_PATH", "The target path must be relative and contained.");
  }
  if (!options.allowStateDirectory && normalized.split(path.sep)[0] === STATE_DIRECTORY) {
    throw new SafePageCommitError("UNSAFE_PATH", "The target path uses a reserved storage location.");
  }
  return normalized;
}


// Return a validated immutable snapshot so consumers cannot change the evidence between planning
// and execution.
function snapshotCandidate(candidate) {
  if (!candidate || typeof candidate !== "object") {
    throw new SafePageCommitError("INVALID_CANDIDATE", "A page candidate is required.");
  }
  for (const field of ["projectId", "pageId", "generatedHash"]) {
    if (typeof candidate[field] !== "string" || candidate[field].length === 0) {
      throw new SafePageCommitError("INVALID_CANDIDATE", `The candidate ${field} is required.`);
    }
  }
  if (typeof candidate.markdown !== "string") {
    throw new SafePageCommitError("INVALID_CANDIDATE", "The candidate markdown must be a string.");
  }
  if (!HASH_PATTERN.test(candidate.generatedHash)) {
    throw new SafePageCommitError("INVALID_CANDIDATE", "The candidate hash is invalid.");
  }
  if (sha256(candidate.markdown) !== candidate.generatedHash) {
    throw new SafePageCommitError("INVALID_CANDIDATE", "The candidate hash does not match its content.");
  }

  let sourceMap;
  try {
    sourceMap = validateSourceMapForMarkdown(candidate.sourceMap, {
      notionPageId: candidate.pageId,
      markdown: candidate.markdown,
      markdownHash: candidate.generatedHash,
    });
  } catch (error) {
    throw new SafePageCommitError("INVALID_CANDIDATE", "The candidate source map is invalid.", { cause: error });
  }

  return Object.freeze({
    projectId: candidate.projectId,
    pageId: candidate.pageId,
    targetRelativePath: normalizeRelativePath(candidate.targetRelativePath),
    markdown: candidate.markdown,
    generatedHash: candidate.generatedHash,
    sourceMap,
  });
}
function assetPathKey(relativePath) {
  return normalizeRelativePath(relativePath).normalize("NFC").toLocaleLowerCase("en-US");
}

module.exports = {
  assetPathKey,
  withJournalReadCache,
  fs,
  path,
  createHash,
  randomUUID,
  validatePersistedSourceMap,
  validateSourceMapForMarkdown,
  validateAssetPlan,
  createAssetCandidate,
  createProjectHierarchy,
  STATE_DIRECTORY,
  MANIFEST_FILE,
  INTENT_FILE,
  LOCK_FILE,
  RUN_LOCK_FILE,
  HASH_PATTERN,
  CONFLICT_STATES,
  MANIFEST_ASSET_KEYS,
  CONFLICT_ASSET_KEYS,
  LEGACY_UNSAFE_STORAGE_MUTATION_TEST_TOKEN,
  SafePageCommitError,
  sha256,
  isMissing,
  normalizeRelativePath,
  snapshotCandidate,
};
