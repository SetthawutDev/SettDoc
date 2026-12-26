/*
 * Purpose: Defines shared constants, errors, and contained-path/evidence primitives used by the schema layers.
 * Used by:
 *   - packages/storage/src/internal/single-page-commit/bundle-records.cjs
 *   - packages/storage/src/internal/single-page-commit/manifest-schema.cjs
 *   - packages/storage/src/internal/single-page-commit/page-records.cjs
 *   - packages/storage/src/internal/single-page-commit/shared.cjs
 */
"use strict";
const { withJournalRead } = require("../../journal-read-cache.cjs");

const { createHash, randomUUID } = require("node:crypto");

const fs = require("node:fs/promises");

const path = require("node:path");


const {
  SAFE_FILESYSTEM_DURABILITY_STATES,
  SAFE_FILESYSTEM_MUTATION_STATES,
  validateSafeFilesystemRelativePath,
} = require("../../../../platform-macos/src/safe-filesystem.cjs");

const {
  MANIFEST_RELATIVE_PATH,
  SafeTransactionMetadataStore,
} = require("../../safe-transaction-metadata.cjs");


const PAGE_TRANSACTION_SCHEMA_VERSION = 1;

const PAGE_TRANSACTIONS_DIRECTORY = ".docnest/page-transactions";

const QUARANTINE_DIRECTORY = ".docnest/quarantine";

const HASH_PATTERN = /^[a-f0-9]{64}$/;

const SAFE_COMPONENT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

const PAGE_TRANSACTION_PHASES = Object.freeze({
  PREPARED: "prepared",
  MUTATION_STARTED: "mutation_started",
  MUTATION_NOT_APPLIED: "mutation_not_applied",
  MUTATION_APPLIED: "mutation_applied",
  MUTATION_UNKNOWN: "mutation_unknown",
  MANIFEST_UNRESOLVED: "manifest_unresolved",
  MANIFEST_ADVANCED: "manifest_advanced",
});

const PHASE_VALUES = new Set(Object.values(PAGE_TRANSACTION_PHASES));

const MUTATION_VALUES = new Set(Object.values(SAFE_FILESYSTEM_MUTATION_STATES));

const DURABILITY_VALUES = new Set(Object.values(SAFE_FILESYSTEM_DURABILITY_STATES));

const RECORD_KEYS = new Set([
  "schemaVersion",
  "transactionId",
  "recordSequence",
  "operation",
  "projectId",
  "pageId",
  "ownershipGeneration",
  "manifestTransactionId",
  "paths",
  "expectedPriorEvidence",
  "candidateEvidence",
  "expectedPriorManifestEvidence",
  "nextManifestSha256",
  "nextEntry",
  "phase",
  "mutationState",
  "durability",
]);

const PATH_KEYS = new Set([
  "targetRelativePath",
  "candidateRelativePath",
  "manifestRelativePath",
]);

const EVIDENCE_KEYS = new Set(["sha256", "identity"]);

const IDENTITY_KEYS = new Set(["type", "device", "inode", "size"]);

// Schema v2 extends the existing 12B2 journal with ordered bundle participants;
// it deliberately reuses the same immutable record publisher and 12B1 manifest transaction.
const BUNDLE_RECORD_KEYS = new Set([
  "schemaVersion",
  "transactionId",
  "recordSequence",
  "operation",
  "projectId",
  "pageId",
  "ownershipGeneration",
  "manifestTransactionId",
  "participants",
  "proofs",
  "expectedPriorManifestEvidence",
  "nextManifestSha256",
  "nextEntry",
  "completedRelativePaths",
  "activeParticipantIndex",
  "phase",
  "mutationState",
  "durability",
]);

const BUNDLE_PARTICIPANT_KEYS = new Set([
  "kind",
  "referenceId",
  "targetRelativePath",
  "candidateRelativePath",
  "expectedPriorEvidence",
  "candidateEvidence",
]);

const BUNDLE_PROOF_KEYS = new Set([
  "kind",
  "referenceId",
  "targetRelativePath",
  "expectedEvidence",
]);


class SafeSinglePageCommitError extends Error {
  constructor(code, message, options = {}) {
    super(message, options);
    this.name = "SafeSinglePageCommitError";
    this.code = code;
    for (const key of ["transactionId", "mutationState", "durability"]) {
      if (options[key] !== undefined) this[key] = options[key];
    }
  }
}


function hasExactKeys(value, keys) {
  return value !== null
    && typeof value === "object"
    && !Array.isArray(value)
    && Object.keys(value).length === keys.size
    && Object.keys(value).every((key) => keys.has(key));
}


function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}


function serializeJson(value) {
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`, "utf8");
}


function requireSafeComponent(value, name) {
  if (typeof value !== "string" || !SAFE_COMPONENT_PATTERN.test(value)) {
    throw new SafeSinglePageCommitError("INVALID_TRANSACTION", `${name} is invalid.`);
  }
  return value;
}


// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function requireIdentityString(value, name) {
  if (typeof value !== "string"
    || value.length === 0
    || value.length > 1024
    || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new SafeSinglePageCommitError("INVALID_TRANSACTION", `${name} is invalid.`);
  }
  return value;
}


// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function requireCanonicalPagePath(value) {
  let canonical;
  try {
    canonical = validateSafeFilesystemRelativePath(value);
  } catch {
    throw new SafeSinglePageCommitError(
      "UNSAFE_PATH",
      "The page target does not satisfy the canonical SafeFilesystem path contract.",
    );
  }
  if (canonical.split("/")[0] === ".docnest") {
    throw new SafeSinglePageCommitError("UNSAFE_PATH", "The page target uses reserved storage.");
  }
  return canonical;
}


function requireInternalPath(value) {
  try {
    return validateSafeFilesystemRelativePath(value);
  } catch {
    throw new SafeSinglePageCommitError("INVALID_TRANSACTION", "An internal path is invalid.");
  }
}


// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function validateIdentity(value) {
  if (!hasExactKeys(value, IDENTITY_KEYS)
    || value.type !== "file"
    || !/^\d+$/.test(value.device)
    || !/^\d+$/.test(value.inode)
    || !/^\d+$/.test(value.size)) {
    throw new SafeSinglePageCommitError("INVALID_TRANSACTION", "Object identity is invalid.");
  }
  return Object.freeze({ ...value });
}


function validateEvidence(value, nullable = false) {
  if (nullable && value === null) return null;
  if (!hasExactKeys(value, EVIDENCE_KEYS) || !HASH_PATTERN.test(value.sha256 || "")) {
    throw new SafeSinglePageCommitError("INVALID_TRANSACTION", "Object evidence is invalid.");
  }
  return Object.freeze({ sha256: value.sha256, identity: validateIdentity(value.identity) });
}


function evidenceFromObservation(observation) {
  if (!observation) return null;
  return Object.freeze({
    sha256: observation.sha256,
    identity: Object.freeze({ ...observation.identity }),
  });
}


function sameIdentity(left, right) {
  return left !== null
    && right !== null
    && left.type === right.type
    && left.device === right.device
    && left.inode === right.inode
    && left.size === right.size;
}


function sameEvidence(left, right) {
  return left !== null
    && right !== null
    && left.sha256 === right.sha256
    && sameIdentity(left.identity, right.identity);
}


function evidenceMatches(observation, expected) {
  if (observation === null || expected === null) return observation === null && expected === null;
  return sameEvidence(evidenceFromObservation(observation), expected);
}
module.exports = {
  withJournalRead,
  createHash,
  randomUUID,
  fs,
  path,
  SAFE_FILESYSTEM_DURABILITY_STATES,
  SAFE_FILESYSTEM_MUTATION_STATES,
  validateSafeFilesystemRelativePath,
  MANIFEST_RELATIVE_PATH,
  SafeTransactionMetadataStore,
  PAGE_TRANSACTION_SCHEMA_VERSION,
  PAGE_TRANSACTIONS_DIRECTORY,
  QUARANTINE_DIRECTORY,
  HASH_PATTERN,
  SAFE_COMPONENT_PATTERN,
  PAGE_TRANSACTION_PHASES,
  PHASE_VALUES,
  MUTATION_VALUES,
  DURABILITY_VALUES,
  RECORD_KEYS,
  PATH_KEYS,
  EVIDENCE_KEYS,
  IDENTITY_KEYS,
  BUNDLE_RECORD_KEYS,
  BUNDLE_PARTICIPANT_KEYS,
  BUNDLE_PROOF_KEYS,
  SafeSinglePageCommitError,
  hasExactKeys,
  sha256,
  serializeJson,
  requireSafeComponent,
  requireIdentityString,
  requireCanonicalPagePath,
  requireInternalPath,
  validateIdentity,
  validateEvidence,
  evidenceFromObservation,
  sameIdentity,
  sameEvidence,
  evidenceMatches,
};
