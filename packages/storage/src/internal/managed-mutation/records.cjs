/*
 * Purpose: Validates immutable journal records, evidence, and permitted state transitions.
 * Used by:
 *   - packages/storage/src/internal/managed-mutation/shared.cjs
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
  QUARANTINE_DIRECTORY,
  SafeTransactionMetadataStore,
} = require("../../safe-transaction-metadata.cjs");

const { validateManifest } = require("../../safe-page-commit.cjs");


const MANAGED_MUTATIONS_DIRECTORY = ".docnest/managed-mutations";

const SCHEMA_VERSION = 1;

const HASH_PATTERN = /^[a-f0-9]{64}$/;

const COMPONENT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

const PHASES = Object.freeze({
  PREPARED: "prepared",
  MUTATION_STARTED: "mutation_started",
  MUTATION_NOT_APPLIED: "mutation_not_applied",
  MUTATION_APPLIED: "mutation_applied",
  MUTATION_UNKNOWN: "mutation_unknown",
  MANIFEST_UNRESOLVED: "manifest_unresolved",
  MANIFEST_ADVANCED: "manifest_advanced",
});

const PHASE_VALUES = new Set(Object.values(PHASES));

const MUTATION_VALUES = new Set(Object.values(SAFE_FILESYSTEM_MUTATION_STATES));

const DURABILITY_VALUES = new Set(Object.values(SAFE_FILESYSTEM_DURABILITY_STATES));

const EVIDENCE_KEYS = new Set(["sha256", "identity"]);

const IDENTITY_KEYS = new Set(["type", "device", "inode", "size"]);

const PARTICIPANT_KEYS = new Set([
  "kind",
  "referenceId",
  "sourceRelativePath",
  "destinationRelativePath",
  "expectedSourceEvidence",
]);

const RECORD_KEYS = new Set([
  "schemaVersion",
  "transactionId",
  "recordSequence",
  "operation",
  "projectId",
  "pageId",
  "ownershipGeneration",
  "manifestTransactionId",
  "participants",
  "expectedPriorManifestEvidence",
  "nextManifestSha256",
  "previousEntry",
  "nextEntry",
  "authority",
  "completedCount",
  "activeParticipantIndex",
  "phase",
  "mutationState",
  "durability",
]);


class SafeManagedMutationError extends Error {
  constructor(code, message, options = {}) {
    super(message, options);
    this.name = "SafeManagedMutationError";
    this.code = code;
    for (const key of ["transactionId", "mutationState", "durability"]) {
      if (options[key] !== undefined) this[key] = options[key];
    }
  }
}


function exactKeys(value, keys) {
  return value !== null
    && typeof value === "object"
    && !Array.isArray(value)
    && Object.keys(value).length === keys.size
    && Object.keys(value).every((key) => keys.has(key));
}


function requireComponent(value, name) {
  if (typeof value !== "string" || !COMPONENT_PATTERN.test(value)) {
    throw new SafeManagedMutationError("INVALID_TRANSACTION", `${name} is invalid.`);
  }
  return value;
}


function requireIdentity(value, name) {
  if (typeof value !== "string" || !value || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new SafeManagedMutationError("INVALID_TRANSACTION", `${name} is invalid.`);
  }
  return value;
}


// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function requirePath(value, internal = false) {
  let canonical;
  try {
    canonical = validateSafeFilesystemRelativePath(value);
  } catch {
    throw new SafeManagedMutationError("INVALID_PATH", "A managed mutation path is not canonical.");
  }
  if (!internal && canonical.startsWith(".docnest/")) {
    throw new SafeManagedMutationError("INVALID_PATH", "A managed content path is reserved.");
  }
  return canonical;
}


// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function validateEvidence(value) {
  if (!exactKeys(value, EVIDENCE_KEYS) || !HASH_PATTERN.test(value.sha256 || "")
    || !exactKeys(value.identity, IDENTITY_KEYS)
    || value.identity.type !== "file"
    || !["device", "inode", "size"].every((key) => /^\d+$/.test(value.identity[key]))) {
    throw new SafeManagedMutationError("INVALID_TRANSACTION", "Object evidence is invalid.");
  }
  return Object.freeze({ sha256: value.sha256, identity: Object.freeze({ ...value.identity }) });
}


function evidence(observation) {
  if (!observation) return null;
  return Object.freeze({
    sha256: observation.sha256,
    identity: Object.freeze({ ...observation.identity }),
  });
}


function sameEvidence(left, right) {
  return left !== null && right !== null
    && left.sha256 === right.sha256
    && left.identity.type === right.identity.type
    && left.identity.device === right.identity.device
    && left.identity.inode === right.identity.inode
    && left.identity.size === right.identity.size;
}


function serializeJson(value) {
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`, "utf8");
}


function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}


function entriesEqual(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}


function findEntry(manifest, projectId, pageId) {
  return manifest.pages.find((entry) => entry.projectId === projectId && entry.pageId === pageId)
    || null;
}


function validateEntry(entry) {
  validateManifest({ version: 1, pages: [entry] });
  return Object.freeze(JSON.parse(JSON.stringify(entry)));
}


// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function validateAuthority(value, operation) {
  if (operation === "relocation") {
    if (value !== null) throw new SafeManagedMutationError("INVALID_TRANSACTION", "Relocation authority is invalid.");
    return null;
  }
  if (operation === "project_cleanup") {
    if (!exactKeys(value, new Set(["rootPageId"])) || typeof value.rootPageId !== "string" || !value.rootPageId) {
      throw new SafeManagedMutationError("INVALID_TRANSACTION", "Project cleanup authority is invalid.");
    }
    return Object.freeze({ ...value });
  }
  const keys = new Set(["rootPageId", "completedAt", "generation"]);
  if (!exactKeys(value, keys)
    || typeof value.rootPageId !== "string" || !value.rootPageId
    || typeof value.completedAt !== "string" || !value.completedAt
    || !Number.isInteger(value.generation) || value.generation <= 0) {
    throw new SafeManagedMutationError("INVALID_TRANSACTION", "Removal authority is invalid.");
  }
  return Object.freeze({ ...value });
}


// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function validateParticipant(input, operation, transactionId, index) {
  if (!exactKeys(input, PARTICIPANT_KEYS)
    || !["page", "asset"].includes(input.kind)
    || (input.kind === "page" ? input.referenceId !== null : typeof input.referenceId !== "string")) {
    throw new SafeManagedMutationError("INVALID_TRANSACTION", "A managed mutation participant is invalid.");
  }
  const sourceRelativePath = requirePath(input.sourceRelativePath);
  const destinationRelativePath = requirePath(
    input.destinationRelativePath,
    operation !== "relocation",
  );
  if (sourceRelativePath === destinationRelativePath) {
    throw new SafeManagedMutationError("INVALID_TRANSACTION", "A managed mutation cannot move onto itself.");
  }
  if (operation !== "relocation") {
    const expectedPrefix = `${operation === "authoritative_removal" ? ".docnest/archive" : QUARANTINE_DIRECTORY}/${transactionId}-${String(index)
      .padStart(4, "0")}-`;
    if (!destinationRelativePath.startsWith(expectedPrefix)) {
      throw new SafeManagedMutationError("INVALID_TRANSACTION", "A removal capture path is unauthorized.");
    }
  }
  return Object.freeze({
    kind: input.kind,
    referenceId: input.referenceId,
    sourceRelativePath,
    destinationRelativePath,
    expectedSourceEvidence: validateEvidence(input.expectedSourceEvidence),
  });
}


function validatePhaseState(record) {
  if (!PHASE_VALUES.has(record.phase)
    || !MUTATION_VALUES.has(record.mutationState)
    || !DURABILITY_VALUES.has(record.durability)) return false;
  if (record.phase === PHASES.PREPARED) {
    return [SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED, SAFE_FILESYSTEM_MUTATION_STATES.APPLIED]
      .includes(record.mutationState);
  }
  if (record.phase === PHASES.MUTATION_STARTED
    || record.phase === PHASES.MUTATION_UNKNOWN) {
    return record.mutationState === SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN
      && record.durability === SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN;
  }
  if (record.phase === PHASES.MUTATION_NOT_APPLIED) {
    return record.mutationState === SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED
      && record.durability === SAFE_FILESYSTEM_DURABILITY_STATES.NOT_ATTEMPTED;
  }
  return record.mutationState === SAFE_FILESYSTEM_MUTATION_STATES.APPLIED
    && [SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN, SAFE_FILESYSTEM_DURABILITY_STATES.FAILED]
      .includes(record.durability);
}


// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function validateRecord(input) {
  if (!exactKeys(input, RECORD_KEYS)
    || input.schemaVersion !== SCHEMA_VERSION
    || !Number.isInteger(input.recordSequence) || input.recordSequence < 1
    || !["relocation", "managed_removal", "authoritative_removal", "project_cleanup"].includes(input.operation)
    || !Array.isArray(input.participants)
    || !HASH_PATTERN.test(input.nextManifestSha256 || "")
    || !Number.isInteger(input.completedCount) || input.completedCount < 0) {
    throw new SafeManagedMutationError("INVALID_TRANSACTION", "A managed mutation record is invalid.");
  }
  const transactionId = requireComponent(input.transactionId, "transactionId");
  const participants = input.participants.map((participant, index) =>
    validateParticipant(participant, input.operation, transactionId, index));
  if (input.completedCount > participants.length
    || new Set(participants.flatMap((item) => [item.sourceRelativePath, item.destinationRelativePath])).size
      !== participants.length * 2) {
    throw new SafeManagedMutationError("INVALID_TRANSACTION", "Managed mutation paths are invalid.");
  }
  const active = input.activeParticipantIndex;
  if (active !== null && (!Number.isInteger(active)
    || active !== input.completedCount || active >= participants.length)) {
    throw new SafeManagedMutationError("INVALID_TRANSACTION", "Managed mutation progress is invalid.");
  }
  const previousEntry = validateEntry(input.previousEntry);
  if (input.operation === "authoritative_removal") {
    const expected = [{ kind: "page", referenceId: null, sourceRelativePath: previousEntry.targetRelativePath },
      ...(previousEntry.assets || []).map((asset) => ({ kind: "asset", referenceId: asset.referenceId, sourceRelativePath: asset.targetRelativePath }))];
    if (participants.length !== expected.length || expected.some((file) => !participants.some((participant) =>
      participant.kind === file.kind && participant.referenceId === file.referenceId
        && participant.sourceRelativePath === file.sourceRelativePath))) {
      throw new SafeManagedMutationError("INVALID_TRANSACTION", "Archive participants do not cover owned output.");
    }
  }
  const nextEntry = input.operation === "relocation" ? validateEntry(input.nextEntry) : null;
  if ((input.operation !== "relocation" && input.nextEntry !== null)
    || previousEntry.projectId !== input.projectId
    || previousEntry.pageId !== input.pageId
    || previousEntry.ownershipId !== input.ownershipGeneration
    || (nextEntry && (nextEntry.projectId !== input.projectId
      || nextEntry.pageId !== input.pageId
      || nextEntry.ownershipId !== input.ownershipGeneration))) {
    throw new SafeManagedMutationError("INVALID_TRANSACTION", "Managed ownership evidence is invalid.");
  }
  const record = {
    schemaVersion: SCHEMA_VERSION,
    transactionId,
    recordSequence: input.recordSequence,
    operation: input.operation,
    projectId: requireIdentity(input.projectId, "projectId"),
    pageId: requireIdentity(input.pageId, "pageId"),
    ownershipGeneration: requireIdentity(input.ownershipGeneration, "ownershipGeneration"),
    manifestTransactionId: requireComponent(input.manifestTransactionId, "manifestTransactionId"),
    participants: Object.freeze(participants),
    expectedPriorManifestEvidence: validateEvidence(input.expectedPriorManifestEvidence),
    nextManifestSha256: input.nextManifestSha256,
    previousEntry,
    nextEntry,
    authority: validateAuthority(input.authority, input.operation),
    completedCount: input.completedCount,
    activeParticipantIndex: active,
    phase: input.phase,
    mutationState: input.mutationState,
    durability: input.durability,
  };
  if (!validatePhaseState(record)
    || (record.phase === PHASES.MUTATION_STARTED && active === null)
    || (![PHASES.MUTATION_STARTED, PHASES.MUTATION_UNKNOWN, PHASES.MUTATION_NOT_APPLIED].includes(record.phase)
      && active !== null)
    || ([PHASES.MUTATION_APPLIED, PHASES.MANIFEST_UNRESOLVED, PHASES.MANIFEST_ADVANCED]
      .includes(record.phase) && record.completedCount !== participants.length)) {
    throw new SafeManagedMutationError("INVALID_TRANSACTION", "Managed mutation phase evidence is invalid.");
  }
  return Object.freeze(record);
}


function immutableFields(record) {
  const { recordSequence, completedCount, activeParticipantIndex, phase, mutationState, durability, ...rest } = record;
  return JSON.stringify(rest);
}


function transitionAllowed(previous, next) {
  if (next.recordSequence !== previous.recordSequence + 1
    || immutableFields(previous) !== immutableFields(next)) return false;
  if (previous.phase === PHASES.MUTATION_NOT_APPLIED && previous.operation === "authoritative_removal") {
    return next.phase === PHASES.PREPARED && next.completedCount === previous.completedCount
      && next.activeParticipantIndex === null;
  }
  if ([PHASES.MUTATION_NOT_APPLIED, PHASES.MANIFEST_ADVANCED].includes(previous.phase)) return false;
  if (previous.phase === PHASES.MUTATION_STARTED || previous.phase === PHASES.MUTATION_UNKNOWN) {
    if ([PHASES.MUTATION_NOT_APPLIED, PHASES.MUTATION_UNKNOWN].includes(next.phase)) {
      return next.completedCount === previous.completedCount
        && next.activeParticipantIndex === previous.activeParticipantIndex;
    }
    return next.phase === PHASES.PREPARED
      && next.completedCount === previous.completedCount + 1
      && next.activeParticipantIndex === null;
  }
  if (previous.phase === PHASES.PREPARED) {
    if (previous.completedCount === previous.participants.length) {
      return next.phase === PHASES.MUTATION_APPLIED;
    }
    return next.phase === PHASES.MUTATION_STARTED
      && next.completedCount === previous.completedCount
      && next.activeParticipantIndex === previous.completedCount;
  }
  if (previous.phase === PHASES.MUTATION_APPLIED
    || previous.phase === PHASES.MANIFEST_UNRESOLVED) {
    return [PHASES.MANIFEST_UNRESOLVED, PHASES.MANIFEST_ADVANCED].includes(next.phase);
  }
  return false;
}


function nextRecord(record, changes) {
  return validateRecord({ ...record, ...changes, recordSequence: record.recordSequence + 1 });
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
  QUARANTINE_DIRECTORY,
  SafeTransactionMetadataStore,
  validateManifest,
  MANAGED_MUTATIONS_DIRECTORY,
  SCHEMA_VERSION,
  HASH_PATTERN,
  COMPONENT_PATTERN,
  PHASES,
  PHASE_VALUES,
  MUTATION_VALUES,
  DURABILITY_VALUES,
  EVIDENCE_KEYS,
  IDENTITY_KEYS,
  PARTICIPANT_KEYS,
  RECORD_KEYS,
  SafeManagedMutationError,
  exactKeys,
  requireComponent,
  requireIdentity,
  requirePath,
  validateEvidence,
  evidence,
  sameEvidence,
  serializeJson,
  sha256,
  entriesEqual,
  findEntry,
  validateEntry,
  validateAuthority,
  validateParticipant,
  validatePhaseState,
  validateRecord,
  immutableFields,
  transitionAllowed,
  nextRecord,
};
