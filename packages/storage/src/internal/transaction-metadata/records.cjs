/*
 * Purpose: Validates immutable journal records, evidence, and permitted state transitions.
 * Used by:
 *   - packages/storage/src/internal/transaction-metadata/shared.cjs
 */
"use strict";
const { readJournalObservation, rememberJournalObservation } = require("../../journal-read-cache.cjs");

const { withJournalRead } = require("../../journal-read-cache.cjs");

const { constants } = require("node:fs");

const fs = require("node:fs/promises");

const path = require("node:path");

const { createHash, randomUUID } = require("node:crypto");


const {
  SAFE_FILESYSTEM_DURABILITY_STATES,
  SAFE_FILESYSTEM_MUTATION_STATES,
  validateSafeFilesystemRelativePath,
} = require("../../../../platform-macos/src/safe-filesystem.cjs");

const { validateManifest } = require("../../safe-page-commit.cjs");


const TRANSACTION_SCHEMA_VERSION = 1;

const STATE_DIRECTORY = ".docnest";

const TRANSACTIONS_DIRECTORY = ".docnest/transactions";

const QUARANTINE_DIRECTORY = ".docnest/quarantine";

const MANIFEST_RELATIVE_PATH = ".docnest/manifest.json";

const HASH_PATTERN = /^[a-f0-9]{64}$/;

const SAFE_COMPONENT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

const TRANSACTION_PHASES = Object.freeze({
  PREPARED: "prepared",
  MUTATION_NOT_APPLIED: "mutation_not_applied",
  MUTATION_APPLIED: "mutation_applied",
  MUTATION_UNKNOWN: "mutation_unknown",
  MANIFEST_ADVANCED: "manifest_advanced",
});

const PHASE_VALUES = new Set(Object.values(TRANSACTION_PHASES));

const OPERATION_VALUES = new Set(["manifest_create", "manifest_replace"]);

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
  "paths",
  "expectedPriorEvidence",
  "candidateEvidence",
  "phase",
  "mutationState",
  "durability",
]);

const PATH_KEYS = new Set(["manifestRelativePath", "candidateRelativePath"]);

const EVIDENCE_KEYS = new Set(["sha256", "identity"]);

const IDENTITY_KEYS = new Set(["type", "device", "inode", "size"]);


// This layer durably orders synchronized, immutable evidence before namespace
// mutation and verifies exact object identities afterward. SafeFilesystem makes
// the namespace change atomic; its durability value remains authoritative and
// is never promoted beyond "unknown" or "failed" here. Captured byte-bearing
// objects are deliberately retained.

class SafeTransactionMetadataError extends Error {
  constructor(code, message, options = {}) {
    super(message);
    this.name = "SafeTransactionMetadataError";
    this.code = code;
    for (const key of [
      "transactionId",
      "mutationState",
      "durability",
      "stagedRelativePath",
    ]) {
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


function isMissing(error) {
  return error?.code === "ENOENT";
}


// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function requireIdentityString(value, name, nullable = false) {
  if (nullable && value === null) return null;
  if (typeof value !== "string"
    || value.length === 0
    || value.length > 256
    || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new SafeTransactionMetadataError("INVALID_TRANSACTION", `${name} is invalid.`);
  }
  return value;
}


function requireSafeComponent(value, name) {
  if (typeof value !== "string" || !SAFE_COMPONENT_PATTERN.test(value)) {
    throw new SafeTransactionMetadataError("INVALID_TRANSACTION", `${name} is invalid.`);
  }
  return value;
}


// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function requireStorageRelativePath(value, options = {}) {
  let canonical;
  try {
    canonical = validateSafeFilesystemRelativePath(value);
  } catch {
    throw new SafeTransactionMetadataError(
      "INVALID_PATH",
      "The Storage relative path is not canonical.",
    );
  }
  if (!options.internal && canonical.split("/")[0] === STATE_DIRECTORY) {
    throw new SafeTransactionMetadataError(
      "RESERVED_PATH",
      "The Storage relative path targets reserved metadata.",
    );
  }
  return canonical;
}


// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function validateIdentity(value) {
  if (!hasExactKeys(value, IDENTITY_KEYS)
    || value.type !== "file"
    || !/^\d+$/.test(value.device)
    || !/^\d+$/.test(value.inode)
    || !/^\d+$/.test(value.size)) {
    throw new SafeTransactionMetadataError(
      "INVALID_TRANSACTION",
      "Transaction object identity evidence is invalid.",
    );
  }
  return Object.freeze({ ...value });
}


// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function validateEvidence(value, nullable = false) {
  if (nullable && value === null) return null;
  if (!hasExactKeys(value, EVIDENCE_KEYS) || !HASH_PATTERN.test(value.sha256 || "")) {
    throw new SafeTransactionMetadataError(
      "INVALID_TRANSACTION",
      "Transaction hash evidence is invalid.",
    );
  }
  return Object.freeze({ sha256: value.sha256, identity: validateIdentity(value.identity) });
}


function validatePhaseState(phase, mutationState, durability) {
  if (!PHASE_VALUES.has(phase)
    || !MUTATION_VALUES.has(mutationState)
    || !DURABILITY_VALUES.has(durability)) {
    return false;
  }
  if (phase === TRANSACTION_PHASES.PREPARED) {
    return mutationState === SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED
      && durability === SAFE_FILESYSTEM_DURABILITY_STATES.NOT_ATTEMPTED;
  }
  if (phase === TRANSACTION_PHASES.MUTATION_NOT_APPLIED) {
    return mutationState === SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED
      && durability === SAFE_FILESYSTEM_DURABILITY_STATES.NOT_ATTEMPTED;
  }
  if (phase === TRANSACTION_PHASES.MUTATION_UNKNOWN) {
    return mutationState === SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN
      && durability === SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN;
  }
  return mutationState === SAFE_FILESYSTEM_MUTATION_STATES.APPLIED
    && (durability === SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN
      || durability === SAFE_FILESYSTEM_DURABILITY_STATES.FAILED);
}


// Return a validated immutable snapshot so consumers cannot change the evidence between planning
// and execution.
function createTransactionRecord(input) {
  if (!hasExactKeys(input, RECORD_KEYS)
    || input.schemaVersion !== TRANSACTION_SCHEMA_VERSION
    || !Number.isInteger(input.recordSequence)
    || input.recordSequence < 1
    || !OPERATION_VALUES.has(input.operation)
    || !hasExactKeys(input.paths, PATH_KEYS)
    || !validatePhaseState(input.phase, input.mutationState, input.durability)) {
    throw new SafeTransactionMetadataError(
      "INVALID_TRANSACTION",
      "The transaction record is invalid or unsupported.",
    );
  }

  const transactionId = requireSafeComponent(input.transactionId, "transactionId");
  const manifestRelativePath = requireStorageRelativePath(
    input.paths.manifestRelativePath,
    { internal: true },
  );
  const candidateRelativePath = requireStorageRelativePath(
    input.paths.candidateRelativePath,
    { internal: true },
  );
  if (manifestRelativePath !== MANIFEST_RELATIVE_PATH
    || !candidateRelativePath.startsWith(`${QUARANTINE_DIRECTORY}/${transactionId}-`)) {
    throw new SafeTransactionMetadataError(
      "INVALID_TRANSACTION",
      "The transaction metadata paths are not authorized.",
    );
  }

  const expectedPriorEvidence = validateEvidence(input.expectedPriorEvidence, true);
  if ((input.operation === "manifest_create" && expectedPriorEvidence !== null)
    || (input.operation === "manifest_replace" && expectedPriorEvidence === null)) {
    throw new SafeTransactionMetadataError(
      "INVALID_TRANSACTION",
      "The manifest operation does not match its prior evidence.",
    );
  }

  return Object.freeze({
    schemaVersion: TRANSACTION_SCHEMA_VERSION,
    transactionId,
    recordSequence: input.recordSequence,
    operation: input.operation,
    projectId: requireIdentityString(input.projectId, "projectId"),
    pageId: requireIdentityString(input.pageId, "pageId", true),
    ownershipGeneration: requireIdentityString(
      input.ownershipGeneration,
      "ownershipGeneration",
      true,
    ),
    paths: Object.freeze({ manifestRelativePath, candidateRelativePath }),
    expectedPriorEvidence,
    candidateEvidence: validateEvidence(input.candidateEvidence),
    phase: input.phase,
    mutationState: input.mutationState,
    durability: input.durability,
  });
}


function nextRecord(previous, phase, mutationState, durability) {
  return createTransactionRecord({
    ...previous,
    recordSequence: previous.recordSequence + 1,
    phase,
    mutationState,
    durability,
  });
}


function serializeJson(value) {
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`, "utf8");
}


function identityFromInspection(entry) {
  if (!entry?.exists || entry.type !== "file") return null;
  return Object.freeze({
    type: entry.type,
    device: entry.device,
    inode: entry.inode,
    size: entry.size,
  });
}


function identityFromStat(status, type = "file") {
  return Object.freeze({
    type,
    device: String(status.dev),
    inode: String(status.ino),
    size: String(status.size),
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


function recordEvidence(observation) {
  if (!observation) return null;
  return Object.freeze({ sha256: observation.sha256, identity: observation.identity });
}


function immutableRecordFields(record) {
  return JSON.stringify({
    schemaVersion: record.schemaVersion,
    transactionId: record.transactionId,
    operation: record.operation,
    projectId: record.projectId,
    pageId: record.pageId,
    ownershipGeneration: record.ownershipGeneration,
    paths: record.paths,
    expectedPriorEvidence: record.expectedPriorEvidence,
    candidateEvidence: record.candidateEvidence,
  });
}


function transitionAllowed(previous, next) {
  if (next.recordSequence !== previous.recordSequence + 1) return false;
  if (immutableRecordFields(previous) !== immutableRecordFields(next)) return false;
  if (previous.phase === TRANSACTION_PHASES.PREPARED) {
    return [
      TRANSACTION_PHASES.MUTATION_NOT_APPLIED,
      TRANSACTION_PHASES.MUTATION_APPLIED,
      TRANSACTION_PHASES.MUTATION_UNKNOWN,
    ].includes(next.phase);
  }
  if (previous.phase === TRANSACTION_PHASES.MUTATION_UNKNOWN) {
    return [
      TRANSACTION_PHASES.MUTATION_NOT_APPLIED,
      TRANSACTION_PHASES.MUTATION_APPLIED,
    ].includes(next.phase);
  }
  return previous.phase === TRANSACTION_PHASES.MUTATION_APPLIED
    && next.phase === TRANSACTION_PHASES.MANIFEST_ADVANCED;
}


// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function validateManifestForPublication(value) {
  let validated;
  try {
    validated = validateManifest(value);
    for (const page of validated.pages) {
      requireStorageRelativePath(page.targetRelativePath);
      for (const asset of page.assets || []) {
        requireStorageRelativePath(asset.targetRelativePath);
      }
    }
  } catch (error) {
    if (error instanceof SafeTransactionMetadataError) throw error;
    throw new SafeTransactionMetadataError("INVALID_MANIFEST", "The manifest is invalid.");
  }
  return validated;
}
module.exports = {
  readJournalObservation,
  rememberJournalObservation,
  withJournalRead,
  constants,
  fs,
  path,
  createHash,
  randomUUID,
  SAFE_FILESYSTEM_DURABILITY_STATES,
  SAFE_FILESYSTEM_MUTATION_STATES,
  validateSafeFilesystemRelativePath,
  validateManifest,
  TRANSACTION_SCHEMA_VERSION,
  STATE_DIRECTORY,
  TRANSACTIONS_DIRECTORY,
  QUARANTINE_DIRECTORY,
  MANIFEST_RELATIVE_PATH,
  HASH_PATTERN,
  SAFE_COMPONENT_PATTERN,
  TRANSACTION_PHASES,
  PHASE_VALUES,
  OPERATION_VALUES,
  MUTATION_VALUES,
  DURABILITY_VALUES,
  RECORD_KEYS,
  PATH_KEYS,
  EVIDENCE_KEYS,
  IDENTITY_KEYS,
  SafeTransactionMetadataError,
  hasExactKeys,
  sha256,
  isMissing,
  requireIdentityString,
  requireSafeComponent,
  requireStorageRelativePath,
  validateIdentity,
  validateEvidence,
  validatePhaseState,
  createTransactionRecord,
  nextRecord,
  serializeJson,
  identityFromInspection,
  identityFromStat,
  sameIdentity,
  sameEvidence,
  recordEvidence,
  immutableRecordFields,
  transitionAllowed,
  validateManifestForPublication,
};
