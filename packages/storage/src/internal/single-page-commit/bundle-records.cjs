/*
 * Purpose: Validates attachment participants, proofs, and bundle state transitions as one coherent transaction.
 * Used by:
 *   - packages/storage/src/internal/single-page-commit/manifest-schema.cjs
 *   - packages/storage/src/internal/single-page-commit/shared.cjs
 */
"use strict";
const {
  path,
  SAFE_FILESYSTEM_DURABILITY_STATES,
  SAFE_FILESYSTEM_MUTATION_STATES,
  QUARANTINE_DIRECTORY,
  HASH_PATTERN,
  PAGE_TRANSACTION_PHASES,
  PHASE_VALUES,
  MUTATION_VALUES,
  DURABILITY_VALUES,
  BUNDLE_RECORD_KEYS,
  BUNDLE_PARTICIPANT_KEYS,
  BUNDLE_PROOF_KEYS,
  SafeSinglePageCommitError,
  hasExactKeys,
  sha256,
  requireSafeComponent,
  requireIdentityString,
  requireCanonicalPagePath,
  requireInternalPath,
  validateEvidence,
  sameEvidence,
} = require("./primitives.cjs");
const { validateEntry, createPageTransactionRecord } = require("./page-records.cjs");


function canonicalPathKey(value) {
  return requireCanonicalPagePath(value).toLocaleLowerCase("en-US");
}


function validateBundlePhaseState(record) {
  const { phase, mutationState, durability } = record;
  if (!PHASE_VALUES.has(phase)
    || !MUTATION_VALUES.has(mutationState)
    || !DURABILITY_VALUES.has(durability)) return false;
  if (phase === PAGE_TRANSACTION_PHASES.PREPARED) {
    if (record.activeParticipantIndex !== null) return false;
    if (record.completedRelativePaths.length === 0) {
      return mutationState === SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED
        && durability === SAFE_FILESYSTEM_DURABILITY_STATES.NOT_ATTEMPTED;
    }
    return mutationState === SAFE_FILESYSTEM_MUTATION_STATES.APPLIED
      && (durability === SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN
        || durability === SAFE_FILESYSTEM_DURABILITY_STATES.FAILED);
  }
  if (phase === PAGE_TRANSACTION_PHASES.MUTATION_STARTED
    || phase === PAGE_TRANSACTION_PHASES.MUTATION_UNKNOWN) {
    return mutationState === SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN
      && durability === SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN;
  }
  if (phase === PAGE_TRANSACTION_PHASES.MUTATION_NOT_APPLIED) {
    return mutationState === SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED
      && durability === SAFE_FILESYSTEM_DURABILITY_STATES.NOT_ATTEMPTED;
  }
  return mutationState === SAFE_FILESYSTEM_MUTATION_STATES.APPLIED
    && (durability === SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN
      || durability === SAFE_FILESYSTEM_DURABILITY_STATES.FAILED);
}


// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function validateBundleParticipant(input, transactionId, index) {
  if (!hasExactKeys(input, BUNDLE_PARTICIPANT_KEYS)
    || !["asset", "page"].includes(input.kind)
    || (input.kind === "page" ? input.referenceId !== null : typeof input.referenceId !== "string")
    || (input.kind === "asset" && input.referenceId.length === 0)) {
    throw new SafeSinglePageCommitError(
      "INVALID_TRANSACTION",
      "A bundle participant is invalid.",
    );
  }
  const targetRelativePath = requireCanonicalPagePath(input.targetRelativePath);
  const candidateRelativePath = requireInternalPath(input.candidateRelativePath);
  const expectedPrefix = `${QUARANTINE_DIRECTORY}/${transactionId}-${String(index)
    .padStart(4, "0")}-`;
  if (!candidateRelativePath.startsWith(expectedPrefix)) {
    throw new SafeSinglePageCommitError(
      "INVALID_TRANSACTION",
      "A bundle candidate path is unauthorized.",
    );
  }
  return Object.freeze({
    kind: input.kind,
    referenceId: input.referenceId,
    targetRelativePath,
    candidateRelativePath,
    expectedPriorEvidence: validateEvidence(input.expectedPriorEvidence, true),
    candidateEvidence: validateEvidence(input.candidateEvidence),
  });
}


// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function validateBundleProof(input) {
  if (!hasExactKeys(input, BUNDLE_PROOF_KEYS)
    || !["asset", "page"].includes(input.kind)
    || (input.kind === "page" ? input.referenceId !== null : typeof input.referenceId !== "string")
    || (input.kind === "asset" && input.referenceId.length === 0)) {
    throw new SafeSinglePageCommitError("INVALID_TRANSACTION", "A bundle proof is invalid.");
  }
  return Object.freeze({
    kind: input.kind,
    referenceId: input.referenceId,
    targetRelativePath: requireCanonicalPagePath(input.targetRelativePath),
    expectedEvidence: validateEvidence(input.expectedEvidence),
  });
}


// Return a validated immutable snapshot so consumers cannot change the evidence between planning
// and execution.
function createBundleTransactionRecord(input) {
  if (!hasExactKeys(input, BUNDLE_RECORD_KEYS)
    || input.schemaVersion !== 2
    || !Number.isInteger(input.recordSequence)
    || input.recordSequence < 1
    || !["page_asset_bundle", "authoritative_bundle"].includes(input.operation)
    || !Array.isArray(input.participants)
    || !Array.isArray(input.proofs)
    || !Array.isArray(input.completedRelativePaths)
    || !HASH_PATTERN.test(input.nextManifestSha256 || "")) {
    throw new SafeSinglePageCommitError("INVALID_TRANSACTION", "The bundle transaction is invalid.");
  }
  const transactionId = requireSafeComponent(input.transactionId, "transactionId");
  const manifestTransactionId = requireSafeComponent(
    input.manifestTransactionId,
    "manifestTransactionId",
  );
  const participants = input.participants.map((participant, index) =>
    validateBundleParticipant(participant, transactionId, index));
  if (participants.filter((participant) => participant.kind === "page").length > 1
    || (participants.some((participant) => participant.kind === "page")
      && participants.at(-1).kind !== "page")) {
    throw new SafeSinglePageCommitError(
      "INVALID_TRANSACTION",
      "Bundle participants must publish assets before Markdown.",
    );
  }
  const participantKeys = participants.map((participant) =>
    canonicalPathKey(participant.targetRelativePath));
  if (new Set(participantKeys).size !== participantKeys.length) {
    throw new SafeSinglePageCommitError(
      "INVALID_TRANSACTION",
      "Bundle participant targets must be unique.",
    );
  }
  const proofs = input.proofs.map(validateBundleProof);
  const proofKeys = proofs.map((proof) => canonicalPathKey(proof.targetRelativePath));
  if (new Set(proofKeys).size !== proofKeys.length) {
    throw new SafeSinglePageCommitError("INVALID_TRANSACTION", "Bundle proofs must be unique.");
  }
  const proofByKey = new Map(proofs.map((proof) => [canonicalPathKey(proof.targetRelativePath), proof]));
  for (const participant of participants) {
    const proof = proofByKey.get(canonicalPathKey(participant.targetRelativePath));
    if (!proof
      || proof.kind !== participant.kind
      || proof.referenceId !== participant.referenceId
      || !sameEvidence(proof.expectedEvidence, participant.candidateEvidence)) {
      throw new SafeSinglePageCommitError(
        "INVALID_TRANSACTION",
        "A bundle participant is missing final-state proof.",
      );
    }
  }
  const completedRelativePaths = input.completedRelativePaths.map(requireCanonicalPagePath);
  if (completedRelativePaths.length > participants.length
    || completedRelativePaths.some((value, index) =>
      value !== participants[index].targetRelativePath)) {
    throw new SafeSinglePageCommitError(
      "INVALID_TRANSACTION",
      "Bundle progress is not an ordered participant prefix.",
    );
  }
  const activeParticipantIndex = input.activeParticipantIndex;
  if (activeParticipantIndex !== null
    && (!Number.isInteger(activeParticipantIndex)
      || activeParticipantIndex !== completedRelativePaths.length
      || activeParticipantIndex >= participants.length)) {
    throw new SafeSinglePageCommitError(
      "INVALID_TRANSACTION",
      "The active bundle participant is invalid.",
    );
  }
  const nextEntry = validateEntry(input.nextEntry, { allowAssets: true });
  if (nextEntry.projectId !== input.projectId
    || nextEntry.pageId !== input.pageId
    || nextEntry.ownershipId !== input.ownershipGeneration) {
    throw new SafeSinglePageCommitError(
      "INVALID_TRANSACTION",
      "Bundle ownership evidence is invalid.",
    );
  }
  const expectedProofs = [
    ["page", null, nextEntry.targetRelativePath, nextEntry.generatedHash],
    ...(nextEntry.assets || []).map((asset) => [
      "asset",
      asset.referenceId,
      asset.targetRelativePath,
      asset.contentHash,
    ]),
  ];
  if (expectedProofs.length !== proofs.length
    || expectedProofs.some(([kind, referenceId, target, hash]) => {
      const proof = proofByKey.get(canonicalPathKey(target));
      return !proof
        || proof.kind !== kind
        || proof.referenceId !== referenceId
        || proof.expectedEvidence.sha256 !== hash;
    })) {
    throw new SafeSinglePageCommitError(
      "INVALID_TRANSACTION",
      "Bundle proofs do not match the next manifest entry.",
    );
  }
  const record = {
    schemaVersion: 2,
    transactionId,
    recordSequence: input.recordSequence,
    operation: input.operation,
    projectId: requireIdentityString(input.projectId, "projectId"),
    pageId: requireIdentityString(input.pageId, "pageId"),
    ownershipGeneration: requireIdentityString(input.ownershipGeneration, "ownershipGeneration"),
    manifestTransactionId,
    participants: Object.freeze(participants),
    proofs: Object.freeze(proofs),
    expectedPriorManifestEvidence: validateEvidence(input.expectedPriorManifestEvidence, true),
    nextManifestSha256: input.nextManifestSha256,
    nextEntry,
    completedRelativePaths: Object.freeze(completedRelativePaths),
    activeParticipantIndex,
    phase: input.phase,
    mutationState: input.mutationState,
    durability: input.durability,
  };
  if (!validateBundlePhaseState(record)) {
    throw new SafeSinglePageCommitError(
      "INVALID_TRANSACTION",
      "Bundle phase evidence is invalid.",
    );
  }
  if (record.phase === PAGE_TRANSACTION_PHASES.MUTATION_STARTED
    && activeParticipantIndex === null) {
    throw new SafeSinglePageCommitError(
      "INVALID_TRANSACTION",
      "A started bundle mutation requires an active participant.",
    );
  }
  if (record.phase !== PAGE_TRANSACTION_PHASES.MUTATION_STARTED
    && record.phase !== PAGE_TRANSACTION_PHASES.MUTATION_NOT_APPLIED
    && record.phase !== PAGE_TRANSACTION_PHASES.MUTATION_UNKNOWN
    && activeParticipantIndex !== null) {
    throw new SafeSinglePageCommitError(
      "INVALID_TRANSACTION",
      "The bundle phase cannot retain an active participant.",
    );
  }
  if ([
    PAGE_TRANSACTION_PHASES.MUTATION_APPLIED,
    PAGE_TRANSACTION_PHASES.MANIFEST_UNRESOLVED,
    PAGE_TRANSACTION_PHASES.MANIFEST_ADVANCED,
  ].includes(record.phase) && completedRelativePaths.length !== participants.length) {
    throw new SafeSinglePageCommitError(
      "INVALID_TRANSACTION",
      "The bundle is not complete enough for its phase.",
    );
  }
  return Object.freeze(record);
}


function validateTransactionRecord(input) {
  return input?.schemaVersion === 2
    ? createBundleTransactionRecord(input)
    : createPageTransactionRecord(input);
}


function bundleImmutableFields(record) {
  return JSON.stringify({
    schemaVersion: record.schemaVersion,
    transactionId: record.transactionId,
    operation: record.operation,
    projectId: record.projectId,
    pageId: record.pageId,
    ownershipGeneration: record.ownershipGeneration,
    manifestTransactionId: record.manifestTransactionId,
    participants: record.participants,
    proofs: record.proofs,
    expectedPriorManifestEvidence: record.expectedPriorManifestEvidence,
    nextManifestSha256: record.nextManifestSha256,
    nextEntry: record.nextEntry,
  });
}


function bundleTransitionAllowed(previous, next) {
  if (next.recordSequence !== previous.recordSequence + 1
    || bundleImmutableFields(previous) !== bundleImmutableFields(next)) return false;
  if (previous.phase === PAGE_TRANSACTION_PHASES.PREPARED) {
    if (previous.completedRelativePaths.length === previous.participants.length) {
      return next.phase === PAGE_TRANSACTION_PHASES.MUTATION_APPLIED;
    }
    if (next.phase === PAGE_TRANSACTION_PHASES.MUTATION_UNKNOWN) {
      return next.activeParticipantIndex === null
        && JSON.stringify(next.completedRelativePaths)
          === JSON.stringify(previous.completedRelativePaths);
    }
    return next.phase === PAGE_TRANSACTION_PHASES.MUTATION_STARTED
      && next.activeParticipantIndex === previous.completedRelativePaths.length
      && JSON.stringify(next.completedRelativePaths)
        === JSON.stringify(previous.completedRelativePaths);
  }
  if (previous.phase === PAGE_TRANSACTION_PHASES.MUTATION_STARTED) {
    if ([
      PAGE_TRANSACTION_PHASES.MUTATION_NOT_APPLIED,
      PAGE_TRANSACTION_PHASES.MUTATION_UNKNOWN,
    ].includes(next.phase)) {
      return next.activeParticipantIndex === previous.activeParticipantIndex
        && JSON.stringify(next.completedRelativePaths)
          === JSON.stringify(previous.completedRelativePaths);
    }
    return next.phase === PAGE_TRANSACTION_PHASES.PREPARED
      && next.activeParticipantIndex === null
      && next.completedRelativePaths.length === previous.completedRelativePaths.length + 1
      && next.completedRelativePaths.at(-1)
        === previous.participants[previous.activeParticipantIndex].targetRelativePath;
  }
  if (previous.phase === PAGE_TRANSACTION_PHASES.MUTATION_APPLIED) {
    return [
      PAGE_TRANSACTION_PHASES.MANIFEST_UNRESOLVED,
      PAGE_TRANSACTION_PHASES.MANIFEST_ADVANCED,
    ].includes(next.phase);
  }
  return false;
}


function nextBundleRecord(previous, changes) {
  return createBundleTransactionRecord({
    ...previous,
    ...changes,
    recordSequence: previous.recordSequence + 1,
  });
}
module.exports = {
  canonicalPathKey,
  validateBundlePhaseState,
  validateBundleParticipant,
  validateBundleProof,
  createBundleTransactionRecord,
  validateTransactionRecord,
  bundleImmutableFields,
  bundleTransitionAllowed,
  nextBundleRecord,
};
