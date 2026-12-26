/*
 * Purpose: Validates single-page journal records and permitted state transitions.
 * Used by:
 *   - packages/storage/src/internal/single-page-commit/bundle-records.cjs
 *   - packages/storage/src/internal/single-page-commit/shared.cjs
 */
"use strict";
const {
  SAFE_FILESYSTEM_DURABILITY_STATES,
  SAFE_FILESYSTEM_MUTATION_STATES,
  MANIFEST_RELATIVE_PATH,
  PAGE_TRANSACTION_SCHEMA_VERSION,
  QUARANTINE_DIRECTORY,
  HASH_PATTERN,
  PAGE_TRANSACTION_PHASES,
  PHASE_VALUES,
  MUTATION_VALUES,
  DURABILITY_VALUES,
  RECORD_KEYS,
  PATH_KEYS,
  SafeSinglePageCommitError,
  hasExactKeys,
  requireSafeComponent,
  requireIdentityString,
  requireCanonicalPagePath,
  requireInternalPath,
  validateEvidence,
} = require("./primitives.cjs");


// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function validateEntry(entry, options = {}) {
  let validateManifest;
  try {
    ({ validateManifest } = require("../../safe-page-commit.cjs"));
    validateManifest({ version: 1, pages: [entry], projects: [] });
  } catch (error) {
    throw new SafeSinglePageCommitError(
      "INVALID_TRANSACTION",
      "The transaction manifest entry is invalid.",
      { cause: error },
    );
  }
  requireCanonicalPagePath(entry.targetRelativePath);
  if (!options.allowAssets && Array.isArray(entry.assets) && entry.assets.length > 0) {
    throw new SafeSinglePageCommitError(
      "INVALID_TRANSACTION",
      "Single-page transactions cannot own asset participants.",
    );
  }
  return Object.freeze(JSON.parse(JSON.stringify(entry)));
}


function validatePhaseState(phase, mutationState, durability) {
  if (!PHASE_VALUES.has(phase)
    || phase === PAGE_TRANSACTION_PHASES.MUTATION_STARTED
    || !MUTATION_VALUES.has(mutationState)
    || !DURABILITY_VALUES.has(durability)) return false;
  if (phase === PAGE_TRANSACTION_PHASES.PREPARED
    || phase === PAGE_TRANSACTION_PHASES.MUTATION_NOT_APPLIED) {
    return mutationState === SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED
      && durability === SAFE_FILESYSTEM_DURABILITY_STATES.NOT_ATTEMPTED;
  }
  if (phase === PAGE_TRANSACTION_PHASES.MUTATION_UNKNOWN) {
    return mutationState === SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN
      && durability === SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN;
  }
  return mutationState === SAFE_FILESYSTEM_MUTATION_STATES.APPLIED
    && (durability === SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN
      || durability === SAFE_FILESYSTEM_DURABILITY_STATES.FAILED);
}


// Return a validated immutable snapshot so consumers cannot change the evidence between planning
// and execution.
function createPageTransactionRecord(input) {
  if (!hasExactKeys(input, RECORD_KEYS)
    || input.schemaVersion !== PAGE_TRANSACTION_SCHEMA_VERSION
    || !Number.isInteger(input.recordSequence)
    || input.recordSequence < 1
    || !["page_create", "page_replace"].includes(input.operation)
    || !hasExactKeys(input.paths, PATH_KEYS)
    || !validatePhaseState(input.phase, input.mutationState, input.durability)
    || !HASH_PATTERN.test(input.nextManifestSha256 || "")) {
    throw new SafeSinglePageCommitError("INVALID_TRANSACTION", "The page transaction is invalid.");
  }

  const transactionId = requireSafeComponent(input.transactionId, "transactionId");
  const manifestTransactionId = requireSafeComponent(
    input.manifestTransactionId,
    "manifestTransactionId",
  );
  const targetRelativePath = requireCanonicalPagePath(input.paths.targetRelativePath);
  const candidateRelativePath = requireInternalPath(input.paths.candidateRelativePath);
  const manifestRelativePath = requireInternalPath(input.paths.manifestRelativePath);
  if (!candidateRelativePath.startsWith(`${QUARANTINE_DIRECTORY}/${transactionId}-`)
    || manifestRelativePath !== MANIFEST_RELATIVE_PATH) {
    throw new SafeSinglePageCommitError("INVALID_TRANSACTION", "Transaction paths are unauthorized.");
  }

  const expectedPriorEvidence = validateEvidence(input.expectedPriorEvidence, true);
  if ((input.operation === "page_create" && expectedPriorEvidence !== null)
    || (input.operation === "page_replace" && expectedPriorEvidence === null)) {
    throw new SafeSinglePageCommitError("INVALID_TRANSACTION", "Page operation evidence is invalid.");
  }

  const nextEntry = validateEntry(input.nextEntry);
  if (nextEntry.projectId !== input.projectId
    || nextEntry.pageId !== input.pageId
    || nextEntry.ownershipId !== input.ownershipGeneration
    || nextEntry.targetRelativePath !== targetRelativePath) {
    throw new SafeSinglePageCommitError("INVALID_TRANSACTION", "Page ownership evidence is invalid.");
  }

  return Object.freeze({
    schemaVersion: PAGE_TRANSACTION_SCHEMA_VERSION,
    transactionId,
    recordSequence: input.recordSequence,
    operation: input.operation,
    projectId: requireIdentityString(input.projectId, "projectId"),
    pageId: requireIdentityString(input.pageId, "pageId"),
    ownershipGeneration: requireIdentityString(input.ownershipGeneration, "ownershipGeneration"),
    manifestTransactionId,
    paths: Object.freeze({ targetRelativePath, candidateRelativePath, manifestRelativePath }),
    expectedPriorEvidence,
    candidateEvidence: validateEvidence(input.candidateEvidence),
    expectedPriorManifestEvidence: validateEvidence(input.expectedPriorManifestEvidence, true),
    nextManifestSha256: input.nextManifestSha256,
    nextEntry,
    phase: input.phase,
    mutationState: input.mutationState,
    durability: input.durability,
  });
}


function immutableFields(record) {
  return JSON.stringify({
    schemaVersion: record.schemaVersion,
    transactionId: record.transactionId,
    operation: record.operation,
    projectId: record.projectId,
    pageId: record.pageId,
    ownershipGeneration: record.ownershipGeneration,
    manifestTransactionId: record.manifestTransactionId,
    paths: record.paths,
    expectedPriorEvidence: record.expectedPriorEvidence,
    candidateEvidence: record.candidateEvidence,
    expectedPriorManifestEvidence: record.expectedPriorManifestEvidence,
    nextManifestSha256: record.nextManifestSha256,
    nextEntry: record.nextEntry,
  });
}


function transitionAllowed(previous, next) {
  if (next.recordSequence !== previous.recordSequence + 1
    || immutableFields(previous) !== immutableFields(next)) return false;
  if (previous.phase === PAGE_TRANSACTION_PHASES.PREPARED) {
    return [
      PAGE_TRANSACTION_PHASES.MUTATION_NOT_APPLIED,
      PAGE_TRANSACTION_PHASES.MUTATION_APPLIED,
      PAGE_TRANSACTION_PHASES.MUTATION_UNKNOWN,
    ].includes(next.phase);
  }
  if (previous.phase === PAGE_TRANSACTION_PHASES.MUTATION_APPLIED) {
    return [
      PAGE_TRANSACTION_PHASES.MANIFEST_UNRESOLVED,
      PAGE_TRANSACTION_PHASES.MANIFEST_ADVANCED,
    ].includes(next.phase);
  }
  return false;
}


function nextRecord(previous, phase, mutationState, durability) {
  return createPageTransactionRecord({
    ...previous,
    recordSequence: previous.recordSequence + 1,
    phase,
    mutationState,
    durability,
  });
}
module.exports = {
  validateEntry,
  validatePhaseState,
  createPageTransactionRecord,
  immutableFields,
  transitionAllowed,
  nextRecord,
};
