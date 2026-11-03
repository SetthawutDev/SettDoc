const { withJournalRead } = require("./journal-read-cache.cjs");
const { createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

const {
  SAFE_FILESYSTEM_DURABILITY_STATES,
  SAFE_FILESYSTEM_MUTATION_STATES,
  validateSafeFilesystemRelativePath,
} = require("../../platform-macos/src/safe-filesystem.cjs");
const {
  MANIFEST_RELATIVE_PATH,
  SafeTransactionMetadataStore,
} = require("./safe-transaction-metadata.cjs");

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

function requireIdentityString(value, name) {
  if (typeof value !== "string"
    || value.length === 0
    || value.length > 1024
    || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new SafeSinglePageCommitError("INVALID_TRANSACTION", `${name} is invalid.`);
  }
  return value;
}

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

function validateEntry(entry, options = {}) {
  let validateManifest;
  try {
    ({ validateManifest } = require("./safe-page-commit.cjs"));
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

function findEntry(manifest, projectId, pageId) {
  return manifest.pages.find((entry) => entry.projectId === projectId && entry.pageId === pageId)
    || null;
}

function entriesEqual(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function buildBundleAssets(previous, plan, requiredHashes) {
  const requiredPaths = new Set(plan.assets.map((asset) =>
    canonicalPathKey(asset.targetRelativePath)));
  const retained = (previous?.assets || [])
    .filter((asset) => !requiredPaths.has(canonicalPathKey(asset.targetRelativePath)))
    .map((asset) => ({ ...asset, required: false }));
  const required = plan.assets.map((asset) => ({
    referenceId: asset.referenceId,
    sourceBlockId: asset.sourceBlockId,
    targetRelativePath: requireCanonicalPagePath(asset.targetRelativePath),
    contentHash: requiredHashes.get(asset.referenceId),
    required: true,
  }));
  return [...retained, ...required].sort((left, right) => {
    const leftKey = `${left.targetRelativePath}\u0000${left.referenceId}`;
    const rightKey = `${right.targetRelativePath}\u0000${right.referenceId}`;
    return leftKey === rightKey ? 0 : leftKey < rightKey ? -1 : 1;
  });
}

function validateBundlePaths(bundle) {
  const pageRelativePath = requireCanonicalPagePath(bundle.page.targetRelativePath);
  if (requireCanonicalPagePath(bundle.plan.pageRelativeMarkdownPath) !== pageRelativePath) {
    throw new SafeSinglePageCommitError("INVALID_ASSET_PLAN",
      "The asset plan does not match the canonical page target.");
  }
  for (const planned of bundle.plan.assets) requireCanonicalPagePath(planned.targetRelativePath);
  return pageRelativePath;
}

class SafeSinglePageCommitter {
  constructor(options = {}) {
    this.fs = options.fileSystem || fs;
    this.randomId = options.randomId || randomUUID;
    this.checkpoint = options.checkpoint || (async () => {});
    if (typeof options.safeFilesystemFactory !== "function") {
      throw new TypeError("A SafeFilesystem factory is required.");
    }
    this.safeFilesystemFactory = options.safeFilesystemFactory;
    this.metadata = options.transactionMetadataStore || new SafeTransactionMetadataStore({
      fileSystem: this.fs,
      randomId: this.randomId,
      safeFilesystemFactory: this.safeFilesystemFactory,
      ...(options.manifestCheckpoint ? { checkpoint: options.manifestCheckpoint } : {}),
    });
  }

  async safeFilesystem(root) {
    const safeFilesystem = await this.safeFilesystemFactory(root);
    if (!safeFilesystem
      || typeof safeFilesystem.inspectEntry !== "function"
      || typeof safeFilesystem.publishExclusive !== "function"
      || typeof safeFilesystem.exchangeEntries !== "function") {
      throw new TypeError("A complete SafeFilesystem implementation is required.");
    }
    return safeFilesystem;
  }

  transactionDirectory(transactionId) {
    return `${PAGE_TRANSACTIONS_DIRECTORY}/${requireSafeComponent(transactionId, "transactionId")}`;
  }

  recordRelativePath(record) {
    return `${this.transactionDirectory(record.transactionId)}/${String(record.recordSequence)
      .padStart(4, "0")}-${record.phase}.json`;
  }

  async ensureLayout(root, safeFilesystem, transactionId = null) {
    await this.metadata.ensureLayout(root, safeFilesystem);
    await this.metadata.ensureDirectory(root, PAGE_TRANSACTIONS_DIRECTORY, safeFilesystem);
    if (transactionId !== null) {
      await this.metadata.ensureDirectory(
        root,
        this.transactionDirectory(transactionId),
        safeFilesystem,
      );
    }
  }

  async publishRecord(root, record, safeFilesystem) {
    const validated = validateTransactionRecord(record);
    await this.ensureLayout(root, safeFilesystem, validated.transactionId);
    const targetRelativePath = this.recordRelativePath(validated);
    const stageId = requireSafeComponent(this.randomId(), "record stage identity");
    const stagedRelativePath = `${this.transactionDirectory(validated.transactionId)}/.stage-${String(
      validated.recordSequence,
    ).padStart(4, "0")}-${stageId}.json`;
    const staged = await this.metadata.writeExclusiveSynced(
      root,
      stagedRelativePath,
      serializeJson(validated),
      safeFilesystem,
    );

    let reportedState;
    try {
      const result = await safeFilesystem.publishExclusive(stagedRelativePath, targetRelativePath);
      reportedState = result.mutationState;
    } catch (error) {
      reportedState = MUTATION_VALUES.has(error?.mutationState)
        ? error.mutationState
        : SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN;
    }

    const [published, remaining] = await Promise.all([
      this.metadata.observeFile(root, targetRelativePath, safeFilesystem),
      this.metadata.observeFile(root, stagedRelativePath, safeFilesystem),
    ]);
    if (sameEvidence(evidenceFromObservation(published), evidenceFromObservation(staged))
      && remaining === null
      && reportedState !== SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED) {
      await this.metadata.syncDirectory(
        root,
        path.posix.dirname(targetRelativePath),
        safeFilesystem,
      );
      const verified = await this.metadata.observeFile(root, targetRelativePath, safeFilesystem);
      if (sameEvidence(evidenceFromObservation(verified), evidenceFromObservation(staged))) {
        return validated;
      }
    }
    throw new SafeSinglePageCommitError(
      published ? "TRANSACTION_COLLISION" : "TRANSACTION_PUBLICATION_UNRESOLVED",
      "The page transaction record could not be published safely.",
      {
        transactionId: validated.transactionId,
        mutationState: "unknown",
        durability: "unknown",
      },
    );
  }

  async readRecords(root, transactionId, safeFilesystem) {
    return withJournalRead(root, this.transactionDirectory(transactionId), safeFilesystem,
      () => this.readRecordsUncached(root, transactionId, safeFilesystem));
  }

  async readRecordsUncached(root, transactionId, safeFilesystem) {
    const directory = this.transactionDirectory(transactionId);
    const names = (await this.fs.readdir(this.metadata.absolutePath(root, directory))).sort();
    const records = [];
    for (const name of names) {
      if (name.startsWith(".stage-")) continue;
      const match = /^(\d{4})-([a-z_]+)\.json$/.exec(name);
      if (!match) {
        throw new SafeSinglePageCommitError(
          "INVALID_TRANSACTION",
          "A page transaction contains unexpected metadata.",
          { transactionId },
        );
      }
      const observed = await this.metadata.observeFile(
        root,
        `${directory}/${name}`,
        safeFilesystem,
      );
      let record;
      try {
        record = validateTransactionRecord(JSON.parse(observed.bytes.toString("utf8")));
      } catch (error) {
        if (error instanceof SafeSinglePageCommitError) throw error;
        throw new SafeSinglePageCommitError(
          "INVALID_TRANSACTION",
          "A page transaction record is malformed.",
          { cause: error, transactionId },
        );
      }
      if (record.transactionId !== transactionId
        || record.recordSequence !== Number(match[1])
        || record.phase !== match[2]) {
        throw new SafeSinglePageCommitError(
          "INVALID_TRANSACTION",
          "A page transaction filename does not match its record.",
          { transactionId },
        );
      }
      records.push(record);
    }
    if (records.length === 0
      || records[0].recordSequence !== 1
      || records[0].phase !== PAGE_TRANSACTION_PHASES.PREPARED) {
      throw new SafeSinglePageCommitError(
        "INVALID_TRANSACTION",
        "A page transaction does not begin with prepared evidence.",
        { transactionId },
      );
    }
    for (let index = 1; index < records.length; index += 1) {
      const allowed = records[index].schemaVersion === 2
        ? records[index - 1].schemaVersion === 2
          && bundleTransitionAllowed(records[index - 1], records[index])
        : records[index - 1].schemaVersion === 1
          && transitionAllowed(records[index - 1], records[index]);
      if (!allowed) {
        throw new SafeSinglePageCommitError(
          "INVALID_TRANSACTION",
          "A page transaction sequence is invalid.",
          { transactionId },
        );
      }
    }
    return records;
  }

  async reconstruct(root, safeFilesystem) {
    await this.ensureLayout(root, safeFilesystem);
    const names = (await this.fs.readdir(
      this.metadata.absolutePath(root, PAGE_TRANSACTIONS_DIRECTORY),
    )).sort();
    const transactions = [];
    for (const transactionId of names) {
      requireSafeComponent(transactionId, "transactionId");
      const inspected = await safeFilesystem.inspectEntry(this.transactionDirectory(transactionId));
      if (!inspected.exists || inspected.type !== "directory") {
        throw new SafeSinglePageCommitError(
          "INVALID_TRANSACTION",
          "A page transaction container is unsafe.",
          { transactionId },
        );
      }
      const records = await this.readRecords(root, transactionId, safeFilesystem);
      transactions.push(Object.freeze({
        transactionId,
        latestRecord: records[records.length - 1],
      }));
    }
    return transactions;
  }

  async classifyPage(record, root, safeFilesystem) {
    const [active, quarantined] = await Promise.all([
      this.metadata.observeFile(root, record.paths.targetRelativePath, safeFilesystem),
      this.metadata.observeFile(root, record.paths.candidateRelativePath, safeFilesystem),
    ]);
    const activeIsCandidate = sameEvidence(
      evidenceFromObservation(active),
      record.candidateEvidence,
    );
    const quarantineIsCandidate = sameEvidence(
      evidenceFromObservation(quarantined),
      record.candidateEvidence,
    );

    if (record.operation === "page_create") {
      if (activeIsCandidate && quarantined === null) return "applied";
      if (quarantineIsCandidate && !activeIsCandidate) return "not_applied";
      return "unknown";
    }

    const activeIsPrior = sameEvidence(
      evidenceFromObservation(active),
      record.expectedPriorEvidence,
    );
    const quarantineIsPrior = sameEvidence(
      evidenceFromObservation(quarantined),
      record.expectedPriorEvidence,
    );
    if (activeIsCandidate && quarantineIsPrior) return "applied";
    if (activeIsPrior && quarantineIsCandidate) return "not_applied";
    if (quarantineIsCandidate && !activeIsCandidate) return "not_applied";
    return "unknown";
  }

  async classifyBundleParticipant(participant, root, safeFilesystem) {
    const [active, quarantined] = await Promise.all([
      this.metadata.observeFile(root, participant.targetRelativePath, safeFilesystem),
      this.metadata.observeFile(root, participant.candidateRelativePath, safeFilesystem),
    ]);
    const activeIsCandidate = sameEvidence(
      evidenceFromObservation(active),
      participant.candidateEvidence,
    );
    const quarantineIsCandidate = sameEvidence(
      evidenceFromObservation(quarantined),
      participant.candidateEvidence,
    );
    if (participant.expectedPriorEvidence === null) {
      if (activeIsCandidate && quarantined === null) return "applied";
      if (quarantineIsCandidate && !activeIsCandidate) return "not_applied";
      return "unknown";
    }
    const activeIsPrior = sameEvidence(
      evidenceFromObservation(active),
      participant.expectedPriorEvidence,
    );
    const quarantineIsPrior = sameEvidence(
      evidenceFromObservation(quarantined),
      participant.expectedPriorEvidence,
    );
    if (activeIsCandidate && quarantineIsPrior) return "applied";
    if (activeIsPrior && quarantineIsCandidate) return "not_applied";
    if (quarantineIsCandidate && !activeIsCandidate) return "not_applied";
    return "unknown";
  }

  async bundleStateIsProven(record, root, safeFilesystem) {
    for (let index = 0; index < record.completedRelativePaths.length; index += 1) {
      if (await this.classifyBundleParticipant(
        record.participants[index],
        root,
        safeFilesystem,
      ) !== "applied") return false;
    }
    if (record.completedRelativePaths.length !== record.participants.length) return false;
    for (const proof of record.proofs) {
      const observed = await this.metadata.observeFile(
        root,
        proof.targetRelativePath,
        safeFilesystem,
      );
      if (!evidenceMatches(observed, proof.expectedEvidence)) return false;
    }
    return true;
  }

  async manifestTransaction(record, root) {
    const transactions = await this.metadata.reconstruct({ storageRoot: root });
    return transactions.find((item) => item.transactionId === record.manifestTransactionId) || null;
  }

  async finalizeManifest(record, root, safeFilesystem) {
    if (await this.classifyPage(record, root, safeFilesystem) !== "applied") {
      const unresolved = nextRecord(
        record,
        PAGE_TRANSACTION_PHASES.MANIFEST_UNRESOLVED,
        SAFE_FILESYSTEM_MUTATION_STATES.APPLIED,
        record.durability,
      );
      await this.publishRecord(root, unresolved, safeFilesystem);
      return Object.freeze({
        status: "unresolved",
        reason: "page_state_changed_before_manifest",
        transactionId: record.transactionId,
      });
    }

    let manifestTransaction = await this.manifestTransaction(record, root);
    if (manifestTransaction) {
      if (manifestTransaction.latestRecord.phase !== "manifest_advanced") {
        const unresolved = nextRecord(
          record,
          PAGE_TRANSACTION_PHASES.MANIFEST_UNRESOLVED,
          SAFE_FILESYSTEM_MUTATION_STATES.APPLIED,
          record.durability,
        );
        await this.publishRecord(root, unresolved, safeFilesystem);
        return Object.freeze({
          status: "unresolved",
          reason: "manifest_not_advanced",
          transactionId: record.transactionId,
        });
      }
      const activeManifest = await this.metadata.observeManifest(root, safeFilesystem);
      if (!sameEvidence(
        evidenceFromObservation(activeManifest),
        manifestTransaction.latestRecord.candidateEvidence,
      ) || activeManifest.sha256 !== record.nextManifestSha256) {
        const unresolved = nextRecord(
          record,
          PAGE_TRANSACTION_PHASES.MANIFEST_UNRESOLVED,
          SAFE_FILESYSTEM_MUTATION_STATES.APPLIED,
          record.durability,
        );
        await this.publishRecord(root, unresolved, safeFilesystem);
        return Object.freeze({
          status: "unresolved",
          reason: "manifest_authority_changed",
          transactionId: record.transactionId,
        });
      }
    } else {
      const currentManifest = await this.metadata.observeManifest(root, safeFilesystem);
      if (!evidenceMatches(currentManifest, record.expectedPriorManifestEvidence)) {
        const unresolved = nextRecord(
          record,
          PAGE_TRANSACTION_PHASES.MANIFEST_UNRESOLVED,
          SAFE_FILESYSTEM_MUTATION_STATES.APPLIED,
          record.durability,
        );
        await this.publishRecord(root, unresolved, safeFilesystem);
        return Object.freeze({
          status: "unresolved",
          reason: "manifest_authority_changed",
          transactionId: record.transactionId,
        });
      }
      const current = currentManifest?.manifest || { version: 1, pages: [], projects: [] };
      const nextManifest = withEntry(current, record.nextEntry);
      if (sha256(serializeJson(nextManifest)) !== record.nextManifestSha256) {
        throw new SafeSinglePageCommitError(
          "INVALID_TRANSACTION",
          "The reconstructed manifest does not match durable transaction evidence.",
          { transactionId: record.transactionId },
        );
      }
      await this.checkpoint("before_manifest_publication", Object.freeze({
        transactionId: record.transactionId,
      }));
      if (await this.classifyPage(record, root, safeFilesystem) !== "applied") {
        const unresolved = nextRecord(
          record,
          PAGE_TRANSACTION_PHASES.MANIFEST_UNRESOLVED,
          SAFE_FILESYSTEM_MUTATION_STATES.APPLIED,
          record.durability,
        );
        await this.publishRecord(root, unresolved, safeFilesystem);
        return Object.freeze({
          status: "unresolved",
          reason: "page_state_changed_before_manifest",
          transactionId: record.transactionId,
        });
      }
      const publication = await this.metadata.publishManifest({
        storageRoot: root,
        transactionId: record.manifestTransactionId,
        projectId: record.projectId,
        pageId: record.pageId,
        ownershipGeneration: record.ownershipGeneration,
        manifest: nextManifest,
      });
      await this.checkpoint("after_manifest_publication", Object.freeze({
        transactionId: record.transactionId,
        status: publication.status,
      }));
      if (publication.status !== "applied") {
        const unresolved = nextRecord(
          record,
          PAGE_TRANSACTION_PHASES.MANIFEST_UNRESOLVED,
          SAFE_FILESYSTEM_MUTATION_STATES.APPLIED,
          record.durability,
        );
        await this.publishRecord(root, unresolved, safeFilesystem);
        return Object.freeze({
          status: "unresolved",
          reason: "manifest_not_advanced",
          transactionId: record.transactionId,
        });
      }
      manifestTransaction = await this.manifestTransaction(record, root);
      if (!manifestTransaction
        || manifestTransaction.latestRecord.phase !== "manifest_advanced") {
        throw new SafeSinglePageCommitError(
          "MANIFEST_VERIFICATION_FAILED",
          "Manifest publication was not proven by its transaction.",
          { transactionId: record.transactionId },
        );
      }
    }

    if (await this.classifyPage(record, root, safeFilesystem) !== "applied") {
      const unresolved = nextRecord(
        record,
        PAGE_TRANSACTION_PHASES.MANIFEST_UNRESOLVED,
        SAFE_FILESYSTEM_MUTATION_STATES.APPLIED,
        record.durability,
      );
      await this.publishRecord(root, unresolved, safeFilesystem);
      return Object.freeze({
        status: "unresolved",
        reason: "page_state_changed_after_manifest",
        transactionId: record.transactionId,
      });
    }

    const advanced = nextRecord(
      record,
      PAGE_TRANSACTION_PHASES.MANIFEST_ADVANCED,
      SAFE_FILESYSTEM_MUTATION_STATES.APPLIED,
      record.durability,
    );
    await this.publishRecord(root, advanced, safeFilesystem);
    return Object.freeze({
      status: "committed",
      generatedHash: record.nextEntry.generatedHash,
      transactionId: record.transactionId,
    });
  }

  async bundleManifestUnresolved(record, root, safeFilesystem, reason) {
    const unresolved = nextBundleRecord(record, {
      activeParticipantIndex: null,
      phase: PAGE_TRANSACTION_PHASES.MANIFEST_UNRESOLVED,
      mutationState: SAFE_FILESYSTEM_MUTATION_STATES.APPLIED,
      durability: record.durability,
    });
    await this.publishRecord(root, unresolved, safeFilesystem);
    return Object.freeze({
      status: "unresolved",
      reason,
      transactionId: record.transactionId,
    });
  }

  async finalizeBundleManifest(record, root, safeFilesystem) {
    if (record.operation === "authoritative_bundle") {
      await this.metadata.syncMutationDirectories(root, record.participants.flatMap((p) =>
        [p.targetRelativePath, p.candidateRelativePath]), safeFilesystem);
    }
    if (!await this.bundleStateIsProven(record, root, safeFilesystem)) {
      return this.bundleManifestUnresolved(
        record,
        root,
        safeFilesystem,
        "bundle_state_changed_before_manifest",
      );
    }
    let manifestTransaction = await this.manifestTransaction(record, root);
    if (manifestTransaction) {
      if (manifestTransaction.latestRecord.phase !== "manifest_advanced") {
        return this.bundleManifestUnresolved(
          record,
          root,
          safeFilesystem,
          "manifest_not_advanced",
        );
      }
      const activeManifest = await this.metadata.observeManifest(root, safeFilesystem);
      if (!sameEvidence(
        evidenceFromObservation(activeManifest),
        manifestTransaction.latestRecord.candidateEvidence,
      ) || activeManifest.sha256 !== record.nextManifestSha256) {
        return this.bundleManifestUnresolved(
          record,
          root,
          safeFilesystem,
          "manifest_authority_changed",
        );
      }
    } else {
      const currentManifest = await this.metadata.observeManifest(root, safeFilesystem);
      if (!evidenceMatches(currentManifest, record.expectedPriorManifestEvidence)) {
        return this.bundleManifestUnresolved(
          record,
          root,
          safeFilesystem,
          "manifest_authority_changed",
        );
      }
      const current = currentManifest?.manifest || { version: 1, pages: [], projects: [] };
      const nextManifest = withEntry(current, record.nextEntry);
      if (sha256(serializeJson(nextManifest)) !== record.nextManifestSha256) {
        throw new SafeSinglePageCommitError(
          "INVALID_TRANSACTION",
          "The reconstructed bundle manifest does not match durable evidence.",
          { transactionId: record.transactionId },
        );
      }
      await this.checkpoint("before_bundle_manifest_publication", Object.freeze({
        transactionId: record.transactionId,
      }));
      if (!await this.bundleStateIsProven(record, root, safeFilesystem)) {
        return this.bundleManifestUnresolved(
          record,
          root,
          safeFilesystem,
          "bundle_state_changed_before_manifest",
        );
      }
      const publication = await this.metadata.publishManifest({
        storageRoot: root,
        transactionId: record.manifestTransactionId,
        projectId: record.projectId,
        pageId: record.pageId,
        ownershipGeneration: record.ownershipGeneration,
        manifest: nextManifest,
      });
      await this.checkpoint("after_bundle_manifest_publication", Object.freeze({
        transactionId: record.transactionId,
        status: publication.status,
      }));
      if (publication.status !== "applied") {
        return this.bundleManifestUnresolved(
          record,
          root,
          safeFilesystem,
          "manifest_not_advanced",
        );
      }
      if (record.operation === "authoritative_bundle" && publication.durability === "failed") {
        return this.bundleManifestUnresolved(record, root, safeFilesystem, "durability_failed");
      }
      manifestTransaction = await this.manifestTransaction(record, root);
      if (!manifestTransaction
        || manifestTransaction.latestRecord.phase !== "manifest_advanced") {
        throw new SafeSinglePageCommitError(
          "MANIFEST_VERIFICATION_FAILED",
          "Bundle manifest publication was not proven by its transaction.",
          { transactionId: record.transactionId },
        );
      }
    }
    if (!await this.bundleStateIsProven(record, root, safeFilesystem)) {
      return this.bundleManifestUnresolved(
        record,
        root,
        safeFilesystem,
        "bundle_state_changed_after_manifest",
      );
    }
    const advanced = nextBundleRecord(record, {
      activeParticipantIndex: null,
      phase: PAGE_TRANSACTION_PHASES.MANIFEST_ADVANCED,
      mutationState: SAFE_FILESYSTEM_MUTATION_STATES.APPLIED,
      durability: record.durability,
    });
    await this.publishRecord(root, advanced, safeFilesystem);
    if (record.operation === "authoritative_bundle" && record.durability === "failed") {
      return Object.freeze({ status: "conflict", reason: "durability_failed", transactionId: record.transactionId });
    }
    await this.discardAuthoritativeCaptures(advanced, root, safeFilesystem);
    return Object.freeze({
      status: "committed",
      generatedHash: record.nextEntry.generatedHash,
      transactionId: record.transactionId,
    });
  }

  async bundleMutationTerminal(record, root, safeFilesystem, classified, reported) {
    if (classified === "not_applied"
      && reported.mutationState !== SAFE_FILESYSTEM_MUTATION_STATES.APPLIED) {
      const notApplied = nextBundleRecord(record, {
        phase: PAGE_TRANSACTION_PHASES.MUTATION_NOT_APPLIED,
        mutationState: SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED,
        durability: SAFE_FILESYSTEM_DURABILITY_STATES.NOT_ATTEMPTED,
      });
      await this.publishRecord(root, notApplied, safeFilesystem);
      return Object.freeze({
        status: "conflict",
        reason: "bundle_participant_not_applied",
        transactionId: record.transactionId,
        participantIndex: record.activeParticipantIndex,
      });
    }
    const unknown = nextBundleRecord(record, {
      phase: PAGE_TRANSACTION_PHASES.MUTATION_UNKNOWN,
      mutationState: SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN,
      durability: SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
    });
    await this.publishRecord(root, unknown, safeFilesystem);
    return Object.freeze({
      status: "conflict",
      reason: "ambiguous_bundle_mutation",
      transactionId: record.transactionId,
      participantIndex: record.activeParticipantIndex,
    });
  }

  async continueBundle(record, root, safeFilesystem) {
    let current = record;
    for (let index = 0; index < current.completedRelativePaths.length; index += 1) {
      if (await this.classifyBundleParticipant(
        current.participants[index],
        root,
        safeFilesystem,
      ) !== "applied") {
        const unknown = nextBundleRecord(current, {
          activeParticipantIndex: null,
          phase: PAGE_TRANSACTION_PHASES.MUTATION_UNKNOWN,
          mutationState: SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN,
          durability: SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
        });
        await this.publishRecord(root, unknown, safeFilesystem);
        return Object.freeze({
          status: "conflict",
          reason: "completed_bundle_participant_changed",
          transactionId: current.transactionId,
          participantIndex: index,
        });
      }
    }
    while (current.completedRelativePaths.length < current.participants.length) {
      const index = current.completedRelativePaths.length;
      const participant = current.participants[index];
      const [active, quarantined] = await Promise.all([
        this.metadata.observeFile(root, participant.targetRelativePath, safeFilesystem),
        this.metadata.observeFile(root, participant.candidateRelativePath, safeFilesystem),
      ]);
      if (!evidenceMatches(active, participant.expectedPriorEvidence)
        || !evidenceMatches(quarantined, participant.candidateEvidence)) {
        const started = nextBundleRecord(current, {
          activeParticipantIndex: index,
          phase: PAGE_TRANSACTION_PHASES.MUTATION_STARTED,
          mutationState: SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN,
          durability: SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
        });
        await this.publishRecord(root, started, safeFilesystem);
        return this.bundleMutationTerminal(
          started,
          root,
          safeFilesystem,
          "not_applied",
          {
            mutationState: SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED,
            durability: SAFE_FILESYSTEM_DURABILITY_STATES.NOT_ATTEMPTED,
          },
        );
      }
      await this.checkpoint("before_bundle_participant_intent", Object.freeze({
        transactionId: current.transactionId,
        participantIndex: index,
        kind: participant.kind,
      }));
      const started = nextBundleRecord(current, {
        activeParticipantIndex: index,
        phase: PAGE_TRANSACTION_PHASES.MUTATION_STARTED,
        mutationState: SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN,
        durability: SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
      });
      await this.publishRecord(root, started, safeFilesystem);
      await this.checkpoint("before_bundle_participant_mutation", Object.freeze({
        transactionId: current.transactionId,
        participantIndex: index,
        kind: participant.kind,
      }));
      let reported;
      try {
        const result = participant.expectedPriorEvidence === null
          ? await safeFilesystem.publishExclusive(
            participant.candidateRelativePath,
            participant.targetRelativePath,
            { source: participant.candidateEvidence.identity, destination: null },
          )
          : await safeFilesystem.exchangeEntries(
            participant.candidateRelativePath,
            participant.targetRelativePath,
            { source: participant.candidateEvidence.identity, destination: participant.expectedPriorEvidence.identity },
          );
        reported = {
          mutationState: result.mutationState,
          durability: result.durability,
        };
      } catch (error) {
        reported = {
          mutationState: MUTATION_VALUES.has(error?.mutationState)
            ? error.mutationState
            : SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN,
          durability: DURABILITY_VALUES.has(error?.durability)
            ? error.durability
            : SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
        };
      }
      await this.checkpoint("after_bundle_participant_mutation", Object.freeze({
        transactionId: current.transactionId,
        participantIndex: index,
        kind: participant.kind,
        mutationState: reported.mutationState,
      }));
      const classified = await this.classifyBundleParticipant(participant, root, safeFilesystem);
      if (classified !== "applied"
        || reported.mutationState === SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED) {
        return this.bundleMutationTerminal(
          started,
          root,
          safeFilesystem,
          classified,
          reported,
        );
      }
      if (record.operation === "authoritative_bundle") {
        await this.metadata.syncMutationDirectories(root, [participant.targetRelativePath, participant.candidateRelativePath], safeFilesystem);
      }
      current = nextBundleRecord(started, {
        completedRelativePaths: [
          ...started.completedRelativePaths,
          participant.targetRelativePath,
        ],
        activeParticipantIndex: null,
        phase: PAGE_TRANSACTION_PHASES.PREPARED,
        mutationState: SAFE_FILESYSTEM_MUTATION_STATES.APPLIED,
        durability: reported.mutationState === SAFE_FILESYSTEM_MUTATION_STATES.APPLIED
          ? reported.durability
          : SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
      });
      await this.publishRecord(root, current, safeFilesystem);
      if (record.operation === "authoritative_bundle" && current.durability === "failed") {
        return Object.freeze({ status: "conflict", reason: "durability_failed", transactionId: record.transactionId });
      }
      await this.checkpoint("after_bundle_participant", Object.freeze({
        transactionId: current.transactionId,
        participantIndex: index,
        kind: participant.kind,
      }));
    }
    const applied = nextBundleRecord(current, {
      activeParticipantIndex: null,
      phase: PAGE_TRANSACTION_PHASES.MUTATION_APPLIED,
      mutationState: SAFE_FILESYSTEM_MUTATION_STATES.APPLIED,
      durability: current.completedRelativePaths.length === 0
        ? SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN
        : current.durability,
    });
    await this.publishRecord(root, applied, safeFilesystem);
    return this.finalizeBundleManifest(applied, root, safeFilesystem);
  }

  async recoverBundleRecord(record, root, safeFilesystem) {
    if (record.operation === "authoritative_bundle" && record.durability === "failed") {
      return Object.freeze({ status: "unresolved", transactionId: record.transactionId });
    }
    if (record.phase === PAGE_TRANSACTION_PHASES.MANIFEST_ADVANCED) {
      await this.discardAuthoritativeCaptures(record, root, safeFilesystem);
      return Object.freeze({ status: "complete", transactionId: record.transactionId });
    }
    if (record.phase === PAGE_TRANSACTION_PHASES.MUTATION_NOT_APPLIED) {
      if (record.operation === "authoritative_bundle" && record.completedRelativePaths.length === 0) {
        return Object.freeze({ status: "complete", transactionId: record.transactionId });
      }
      return Object.freeze({ status: "not_applied", transactionId: record.transactionId });
    }
    if (record.phase === PAGE_TRANSACTION_PHASES.MUTATION_UNKNOWN
      || record.phase === PAGE_TRANSACTION_PHASES.MANIFEST_UNRESOLVED) {
      return Object.freeze({ status: "unresolved", transactionId: record.transactionId });
    }
    if (record.phase === PAGE_TRANSACTION_PHASES.MUTATION_STARTED) {
      const participant = record.participants[record.activeParticipantIndex];
      const classified = await this.classifyBundleParticipant(participant, root, safeFilesystem);
      if (classified !== "applied") {
        return this.bundleMutationTerminal(
          record,
          root,
          safeFilesystem,
          classified,
          {
            mutationState: SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN,
            durability: SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
          },
        );
      }
      const progressed = nextBundleRecord(record, {
        completedRelativePaths: [
          ...record.completedRelativePaths,
          participant.targetRelativePath,
        ],
        activeParticipantIndex: null,
        phase: PAGE_TRANSACTION_PHASES.PREPARED,
        mutationState: SAFE_FILESYSTEM_MUTATION_STATES.APPLIED,
        durability: SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
      });
      await this.publishRecord(root, progressed, safeFilesystem);
      return this.continueBundle(progressed, root, safeFilesystem);
    }
    if (record.phase === PAGE_TRANSACTION_PHASES.PREPARED) {
      return this.continueBundle(record, root, safeFilesystem);
    }
    return this.finalizeBundleManifest(record, root, safeFilesystem);
  }

  async recoverRecord(record, root, safeFilesystem) {
    if (record.phase === PAGE_TRANSACTION_PHASES.MANIFEST_ADVANCED) {
      return Object.freeze({ status: "complete", transactionId: record.transactionId });
    }
    if (record.phase === PAGE_TRANSACTION_PHASES.MUTATION_NOT_APPLIED) {
      return Object.freeze({ status: "not_applied", transactionId: record.transactionId });
    }
    if (record.phase === PAGE_TRANSACTION_PHASES.MUTATION_UNKNOWN
      || record.phase === PAGE_TRANSACTION_PHASES.MANIFEST_UNRESOLVED) {
      return Object.freeze({ status: "unresolved", transactionId: record.transactionId });
    }

    let applied = record;
    if (record.phase === PAGE_TRANSACTION_PHASES.PREPARED) {
      const classified = await this.classifyPage(record, root, safeFilesystem);
      if (classified === "not_applied") {
        const notApplied = nextRecord(
          record,
          PAGE_TRANSACTION_PHASES.MUTATION_NOT_APPLIED,
          SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED,
          SAFE_FILESYSTEM_DURABILITY_STATES.NOT_ATTEMPTED,
        );
        await this.publishRecord(root, notApplied, safeFilesystem);
        return Object.freeze({ status: "not_applied", transactionId: record.transactionId });
      }
      if (classified !== "applied") {
        const unknown = nextRecord(
          record,
          PAGE_TRANSACTION_PHASES.MUTATION_UNKNOWN,
          SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN,
          SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
        );
        await this.publishRecord(root, unknown, safeFilesystem);
        return Object.freeze({ status: "unresolved", transactionId: record.transactionId });
      }
      applied = nextRecord(
        record,
        PAGE_TRANSACTION_PHASES.MUTATION_APPLIED,
        SAFE_FILESYSTEM_MUTATION_STATES.APPLIED,
        SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
      );
      await this.publishRecord(root, applied, safeFilesystem);
    }
    return this.finalizeManifest(applied, root, safeFilesystem);
  }

  async recover({ storageRoot }) {
    const root = await this.metadata.requireStorageRoot(storageRoot);
    await this.metadata.recover({ storageRoot: root });
    const safeFilesystem = await this.safeFilesystem(root);
    const transactions = await this.reconstruct(root, safeFilesystem);
    const results = [];
    for (const transaction of transactions) {
      results.push(transaction.latestRecord.schemaVersion === 2
        ? await this.recoverBundleRecord(transaction.latestRecord, root, safeFilesystem)
        : await this.recoverRecord(transaction.latestRecord, root, safeFilesystem));
    }
    return Object.freeze(results);
  }

  async commit({ storageRoot, candidate }) {
    const root = await this.metadata.requireStorageRoot(storageRoot);
    const targetRelativePath = requireCanonicalPagePath(candidate.targetRelativePath);
    const priorRecovery = await this.recover({ storageRoot: root });
    const blocking = priorRecovery.find((result) =>
      result.status !== "complete" && result.status !== "committed");
    if (blocking) {
      return Object.freeze({
        status: "conflict",
        reason: "unresolved_safe_transaction",
        transactionId: blocking.transactionId,
      });
    }

    const safeFilesystem = await this.safeFilesystem(root);
    const manifestObservation = await this.metadata.observeManifest(root, safeFilesystem);
    const manifest = manifestObservation?.manifest || { version: 1, pages: [], projects: [] };
    const previous = findEntry(manifest, candidate.projectId, candidate.pageId);
    if (previous && previous.targetRelativePath !== targetRelativePath) {
      throw new SafeSinglePageCommitError(
        "PATH_CHANGE_UNSUPPORTED",
        "Page relocation is outside this capability.",
      );
    }
    if (Array.isArray(previous?.assets) && previous.assets.length > 0) {
      throw new SafeSinglePageCommitError(
        "ASSET_PLAN_REQUIRED",
        "A page with asset participants requires the bundle capability.",
      );
    }
    const pathOwner = manifest.pages.find((entry) =>
      entry.targetRelativePath === targetRelativePath
      && (entry.projectId !== candidate.projectId || entry.pageId !== candidate.pageId));
    if (pathOwner) {
      return Object.freeze({ status: "conflict", reason: "managed_path_collision" });
    }

    const active = await this.metadata.observeFile(root, targetRelativePath, safeFilesystem);
    const expectedHash = previous?.generatedHash || null;
    if ((active?.sha256 || null) !== expectedHash) {
      return Object.freeze({
        status: "conflict",
        reason: "unexpected_local_edit",
        expectedGeneratedHash: expectedHash,
        currentHash: active?.sha256 || null,
      });
    }
    if (previous
      && active.sha256 === candidate.generatedHash
      && entriesEqual(previous.sourceMap, candidate.sourceMap)) {
      return Object.freeze({ status: "unchanged", generatedHash: candidate.generatedHash });
    }

    const ownershipGeneration = previous?.ownershipId || requireSafeComponent(
      this.randomId(),
      "ownership generation",
    );
    const nextEntry = Object.freeze({
      projectId: candidate.projectId,
      pageId: candidate.pageId,
      ownershipId: ownershipGeneration,
      targetRelativePath,
      generatedHash: candidate.generatedHash,
      sourceMap: candidate.sourceMap,
    });
    validateEntry(nextEntry);
    const nextManifest = withEntry(manifest, nextEntry);
    const transactionId = requireSafeComponent(`page-${this.randomId()}`, "transactionId");
    const manifestTransactionId = requireSafeComponent(
      `${transactionId}-manifest`,
      "manifestTransactionId",
    );
    const candidateRelativePath = `${QUARANTINE_DIRECTORY}/${transactionId}-page.md`;
    await this.ensureLayout(root, safeFilesystem, transactionId);
    const staged = await this.metadata.writeExclusiveSynced(
      root,
      candidateRelativePath,
      Buffer.from(candidate.markdown, "utf8"),
      safeFilesystem,
    );
    if (staged.sha256 !== candidate.generatedHash) {
      throw new SafeSinglePageCommitError(
        "STAGED_WRITE_INVALID",
        "The staged page bytes do not match the candidate hash.",
        { transactionId },
      );
    }

    const prepared = createPageTransactionRecord({
      schemaVersion: PAGE_TRANSACTION_SCHEMA_VERSION,
      transactionId,
      recordSequence: 1,
      operation: previous ? "page_replace" : "page_create",
      projectId: candidate.projectId,
      pageId: candidate.pageId,
      ownershipGeneration,
      manifestTransactionId,
      paths: {
        targetRelativePath,
        candidateRelativePath,
        manifestRelativePath: MANIFEST_RELATIVE_PATH,
      },
      expectedPriorEvidence: evidenceFromObservation(active),
      candidateEvidence: evidenceFromObservation(staged),
      expectedPriorManifestEvidence: evidenceFromObservation(manifestObservation),
      nextManifestSha256: sha256(serializeJson(nextManifest)),
      nextEntry,
      phase: PAGE_TRANSACTION_PHASES.PREPARED,
      mutationState: SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED,
      durability: SAFE_FILESYSTEM_DURABILITY_STATES.NOT_ATTEMPTED,
    });
    await this.publishRecord(root, prepared, safeFilesystem);
    await this.checkpoint("after_page_intent_publication", Object.freeze({ transactionId }));

    const targetDirectory = path.posix.dirname(targetRelativePath);
    if (targetDirectory !== ".") {
      await this.metadata.ensureDirectory(root, targetDirectory, safeFilesystem);
    }
    await this.checkpoint("before_page_mutation", Object.freeze({ transactionId }));
    const current = await this.metadata.observeFile(root, targetRelativePath, safeFilesystem);
    if (!evidenceMatches(current, prepared.expectedPriorEvidence)) {
      const notApplied = nextRecord(
        prepared,
        PAGE_TRANSACTION_PHASES.MUTATION_NOT_APPLIED,
        SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED,
        SAFE_FILESYSTEM_DURABILITY_STATES.NOT_ATTEMPTED,
      );
      await this.publishRecord(root, notApplied, safeFilesystem);
      return Object.freeze({
        status: "conflict",
        reason: "unexpected_local_edit",
        expectedGeneratedHash: expectedHash,
        currentHash: current?.sha256 || null,
        transactionId,
      });
    }

    let reported;
    try {
      const result = previous
        ? await safeFilesystem.exchangeEntries(candidateRelativePath, targetRelativePath)
        : await safeFilesystem.publishExclusive(candidateRelativePath, targetRelativePath);
      reported = {
        mutationState: result.mutationState,
        durability: result.durability,
      };
    } catch (error) {
      reported = {
        mutationState: MUTATION_VALUES.has(error?.mutationState)
          ? error.mutationState
          : SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN,
        durability: DURABILITY_VALUES.has(error?.durability)
          ? error.durability
          : SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
      };
    }
    await this.checkpoint("after_page_mutation", Object.freeze({
      transactionId,
      mutationState: reported.mutationState,
    }));

    const classified = await this.classifyPage(prepared, root, safeFilesystem);
    let outcome;
    if (classified === "applied"
      && reported.mutationState !== SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED) {
      outcome = nextRecord(
        prepared,
        PAGE_TRANSACTION_PHASES.MUTATION_APPLIED,
        SAFE_FILESYSTEM_MUTATION_STATES.APPLIED,
        reported.mutationState === SAFE_FILESYSTEM_MUTATION_STATES.APPLIED
          ? reported.durability
          : SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
      );
    } else if (classified === "not_applied"
      && reported.mutationState !== SAFE_FILESYSTEM_MUTATION_STATES.APPLIED) {
      outcome = nextRecord(
        prepared,
        PAGE_TRANSACTION_PHASES.MUTATION_NOT_APPLIED,
        SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED,
        SAFE_FILESYSTEM_DURABILITY_STATES.NOT_ATTEMPTED,
      );
    } else {
      outcome = nextRecord(
        prepared,
        PAGE_TRANSACTION_PHASES.MUTATION_UNKNOWN,
        SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN,
        SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
      );
    }
    await this.publishRecord(root, outcome, safeFilesystem);

    if (outcome.phase === PAGE_TRANSACTION_PHASES.MUTATION_NOT_APPLIED) {
      return Object.freeze({
        status: "conflict",
        reason: "page_mutation_not_applied",
        transactionId,
        mutationState: "not_applied",
      });
    }
    if (outcome.phase === PAGE_TRANSACTION_PHASES.MUTATION_UNKNOWN) {
      return Object.freeze({
        status: "conflict",
        reason: "ambiguous_page_mutation",
        transactionId,
        mutationState: "unknown",
      });
    }
    const result = await this.finalizeManifest(outcome, root, safeFilesystem);
    return Object.freeze({
      ...result,
      ...(reported.mutationState === SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN
        ? { reconciled: true }
        : {}),
    });
  }

  async discardAuthoritativeCaptures(record, root, safeFilesystem) {
    if (record.operation !== "authoritative_bundle") return;
    for (const participant of record.participants) {
      if (participant.expectedPriorEvidence) {
        await this.metadata.discardCommittedCapture(root, participant.candidateRelativePath,
          participant.expectedPriorEvidence, safeFilesystem);
      }
    }
  }

  async commitBundle(input) {
    const root = await this.metadata.requireStorageRoot(input.storageRoot);
    validateBundlePaths(input.bundle);
    const priorRecovery = await this.recover({ storageRoot: root });
    const blocking = priorRecovery.find((result) =>
      result.status !== "complete" && result.status !== "committed");
    if (blocking) {
      return Object.freeze({
        status: "conflict",
        reason: "unresolved_safe_transaction",
        transactionId: blocking.transactionId,
      });
    }

    return this.commitBundleAfterRecovery(input);
  }

  // Internal write path: SafePageCommitter holds the project lock and has
  // already completed recovery. Direct callers use commitBundle().
  async commitBundleAfterRecovery({ storageRoot, bundle, conflictDecision = null, ownershipEvidence = null }) {
    const root = await this.metadata.requireStorageRoot(storageRoot);
    const page = bundle.page;
    const plan = bundle.plan;
    const candidatesByReference = bundle.candidatesByReference;
    const pageRelativePath = validateBundlePaths(bundle);

    const safeFilesystem = await this.safeFilesystem(root);
    const manifestObservation = await this.metadata.observeManifest(root, safeFilesystem);
    const manifest = manifestObservation?.manifest || { version: 1, pages: [], projects: [] };
    const previous = findEntry(manifest, page.projectId, page.pageId);
    if (ownershipEvidence && (!previous?.ownershipId || previous.conflict
      || JSON.stringify(previous) !== JSON.stringify(ownershipEvidence.entry))) {
      return Object.freeze({ status: "conflict", reason: "stale_evidence" });
    }
    if (previous && previous.targetRelativePath !== pageRelativePath) {
      throw new SafeSinglePageCommitError(
        "PATH_CHANGE_UNSUPPORTED",
        "Page relocation is outside this capability.",
      );
    }
    if (conflictDecision) {
      if (conflictDecision.projectId !== page.projectId
        || conflictDecision.pageId !== page.pageId
        || !previous
        || previous.ownershipId !== conflictDecision.conflict?.ownershipId
        || previous.generatedHash !== conflictDecision.conflict?.generatedHash
        || JSON.stringify(previous.conflict) !== JSON.stringify(conflictDecision.conflict)) {
        return Object.freeze({ status: "stale_conflict", projectId: page.projectId, pageId: page.pageId });
      }
    }

    const targetKeys = new Set([canonicalPathKey(pageRelativePath)]);
    for (const planned of plan.assets) {
      const key = canonicalPathKey(planned.targetRelativePath);
      if (targetKeys.has(key)) {
        throw new SafeSinglePageCommitError(
          "INVALID_ASSET_PLAN",
          "The bundle contains colliding managed paths.",
        );
      }
      targetKeys.add(key);
    }
    const otherManaged = new Set();
    for (const entry of manifest.pages) {
      if (entry.projectId === page.projectId && entry.pageId === page.pageId) continue;
      otherManaged.add(canonicalPathKey(entry.targetRelativePath));
      for (const asset of entry.assets || []) {
        otherManaged.add(canonicalPathKey(asset.targetRelativePath));
      }
    }
    if ([...targetKeys].some((key) => otherManaged.has(key))) {
      return Object.freeze({ status: "conflict", reason: "managed_path_collision" });
    }

    const pageObservation = await this.metadata.observeFile(root, pageRelativePath, safeFilesystem);
    const sameOwnedObject = (relative, observation) => {
      const known = ownershipEvidence?.files?.[relative];
      return known && observation && known.device === observation.identity.device
        && known.inode === observation.identity.inode;
    };
    if (ownershipEvidence && !sameOwnedObject(pageRelativePath, pageObservation)) {
      return Object.freeze({ status: "conflict", reason: "ownership_changed" });
    }
    const expectedPageHash = ownershipEvidence ? pageObservation.sha256 : conflictDecision
      ? previous.conflict.observedLocalHash
      : previous?.generatedHash || null;
    if ((pageObservation?.sha256 || null) !== expectedPageHash) {
      return Object.freeze({
        status: conflictDecision ? "conflict_changed" : "conflict",
        reason: "unexpected_local_edit",
        fileKind: "page",
        expectedGeneratedHash: expectedPageHash,
        currentHash: pageObservation?.sha256 || null,
      });
    }

    const previousAssets = previous?.assets || [];
    const conflictAssetsByPath = conflictDecision
      ? new Map(previous.conflict.observedAssets.map((asset) => [
        canonicalPathKey(asset.targetRelativePath),
        asset.observedLocalHash,
      ]))
      : null;
    const requiredHashes = new Map();
    const observationsByPath = new Map([[canonicalPathKey(pageRelativePath), pageObservation]]);
    const changed = [];
    for (const planned of plan.assets) {
      const targetRelativePath = requireCanonicalPagePath(planned.targetRelativePath);
      const key = canonicalPathKey(targetRelativePath);
      const prior = previousAssets.find((asset) =>
        canonicalPathKey(asset.targetRelativePath) === key) || null;
      const observed = await this.metadata.observeFile(root, targetRelativePath, safeFilesystem);
      if (ownershipEvidence && prior && !sameOwnedObject(targetRelativePath, observed)) {
        return Object.freeze({ status: "conflict", reason: "ownership_changed" });
      }
      const expectedHash = ownershipEvidence && prior ? observed.sha256 : conflictDecision && prior
        ? conflictAssetsByPath.get(key)
        : prior?.contentHash || null;
      if ((observed?.sha256 || null) !== expectedHash) {
        return Object.freeze({
          status: conflictDecision ? "conflict_changed" : "conflict",
          reason: prior ? "unexpected_local_edit" : "unmanaged_target_collision",
          fileKind: "asset",
          assetReferenceId: planned.referenceId,
          expectedContentHash: expectedHash,
          currentHash: observed?.sha256 || null,
        });
      }
      observationsByPath.set(key, observed);
      const candidate = candidatesByReference.get(planned.referenceId) || null;
      if (!candidate) {
        const reusable = prior
          && prior.referenceId === planned.referenceId
          && prior.sourceBlockId === planned.sourceBlockId
          && canonicalPathKey(prior.targetRelativePath) === key
          && observed?.sha256 === prior.contentHash;
        if (!reusable) {
          throw new SafeSinglePageCommitError(
            "MISSING_ASSET_CANDIDATE",
            "A required asset has no candidate or valid committed output.",
          );
        }
        requiredHashes.set(planned.referenceId, prior.contentHash);
      } else {
        requiredHashes.set(planned.referenceId, candidate.contentHash);
        if (observed?.sha256 !== candidate.contentHash) {
          changed.push({
            kind: "asset",
            referenceId: planned.referenceId,
            targetRelativePath,
            expectedPriorObservation: observed,
            content: candidate.bytes,
            expectedHash: candidate.contentHash,
          });
        }
      }
    }
    const plannedKeys = new Set(plan.assets.map((asset) =>
      canonicalPathKey(asset.targetRelativePath)));
    for (const asset of previousAssets) {
      const key = canonicalPathKey(asset.targetRelativePath);
      if (plannedKeys.has(key)) continue;
      const observed = await this.metadata.observeFile(
        root,
        requireCanonicalPagePath(asset.targetRelativePath),
        safeFilesystem,
      );
      if (ownershipEvidence && !sameOwnedObject(asset.targetRelativePath, observed)) {
        return Object.freeze({ status: "conflict", reason: "ownership_changed" });
      }
      const expectedHash = ownershipEvidence ? observed.sha256 : conflictDecision
        ? conflictAssetsByPath.get(key)
        : asset.contentHash;
      if (observed?.sha256 !== expectedHash) {
        return Object.freeze({
          status: conflictDecision ? "conflict_changed" : "conflict",
          reason: "unexpected_local_edit",
          fileKind: "asset",
          assetReferenceId: asset.referenceId,
          expectedContentHash: expectedHash,
          currentHash: observed?.sha256 || null,
        });
      }
      observationsByPath.set(key, observed);
    }
    if (pageObservation?.sha256 !== page.generatedHash) {
      changed.push({
        kind: "page",
        referenceId: null,
        targetRelativePath: pageRelativePath,
        expectedPriorObservation: pageObservation,
        content: Buffer.from(page.markdown, "utf8"),
        expectedHash: page.generatedHash,
      });
    }

    const ownershipGeneration = previous?.ownershipId || requireSafeComponent(
      this.randomId(),
      "ownership generation",
    );
    const nextEntry = Object.freeze({
      projectId: page.projectId,
      pageId: page.pageId,
      ownershipId: ownershipGeneration,
      targetRelativePath: pageRelativePath,
      generatedHash: page.generatedHash,
      sourceMap: page.sourceMap,
      assets: buildBundleAssets(previous, plan, requiredHashes),
    });
    validateEntry(nextEntry, { allowAssets: true });
    if (changed.length === 0 && entriesEqual(previous, nextEntry)) {
      return Object.freeze({ status: "unchanged", generatedHash: page.generatedHash });
    }

    const nextManifest = withEntry(manifest, nextEntry);
    const transactionId = requireSafeComponent(`bundle-${this.randomId()}`, "transactionId");
    const manifestTransactionId = requireSafeComponent(
      `${transactionId}-manifest`,
      "manifestTransactionId",
    );
    await this.ensureLayout(root, safeFilesystem, transactionId);
    const participants = [];
    for (let index = 0; index < changed.length; index += 1) {
      const item = changed[index];
      const targetDirectory = path.posix.dirname(item.targetRelativePath);
      if (targetDirectory !== ".") {
        await this.metadata.ensureDirectory(root, targetDirectory, safeFilesystem);
      }
      const suffix = item.kind === "page" ? "page.md" : "asset.bin";
      const candidateRelativePath = `${QUARANTINE_DIRECTORY}/${transactionId}-${String(index)
        .padStart(4, "0")}-${suffix}`;
      const staged = await this.metadata.writeExclusiveSynced(
        root,
        candidateRelativePath,
        item.content,
        safeFilesystem,
      );
      if (staged.sha256 !== item.expectedHash) {
        throw new SafeSinglePageCommitError(
          "STAGED_WRITE_INVALID",
          "A staged bundle participant does not match its candidate hash.",
          { transactionId },
        );
      }
      participants.push(Object.freeze({
        kind: item.kind,
        referenceId: item.referenceId,
        targetRelativePath: item.targetRelativePath,
        candidateRelativePath,
        expectedPriorEvidence: evidenceFromObservation(item.expectedPriorObservation),
        candidateEvidence: evidenceFromObservation(staged),
      }));
    }
    const participantByPath = new Map(participants.map((participant) => [
      canonicalPathKey(participant.targetRelativePath),
      participant,
    ]));
    const proofs = [
      { kind: "page", referenceId: null, targetRelativePath: pageRelativePath },
      ...nextEntry.assets.map((asset) => ({
        kind: "asset",
        referenceId: asset.referenceId,
        targetRelativePath: asset.targetRelativePath,
      })),
    ].map((proof) => {
      const key = canonicalPathKey(proof.targetRelativePath);
      const participant = participantByPath.get(key);
      const expectedEvidence = participant
        ? participant.candidateEvidence
        : evidenceFromObservation(observationsByPath.get(key));
      if (!expectedEvidence) {
        throw new SafeSinglePageCommitError(
          "BUNDLE_PROOF_MISSING",
          "The complete intended bundle state could not be proven.",
          { transactionId },
        );
      }
      return Object.freeze({ ...proof, expectedEvidence });
    });
    const prepared = createBundleTransactionRecord({
      schemaVersion: 2,
      transactionId,
      recordSequence: 1,
      operation: ownershipEvidence ? "authoritative_bundle" : "page_asset_bundle",
      projectId: page.projectId,
      pageId: page.pageId,
      ownershipGeneration,
      manifestTransactionId,
      participants,
      proofs,
      expectedPriorManifestEvidence: evidenceFromObservation(manifestObservation),
      nextManifestSha256: sha256(serializeJson(nextManifest)),
      nextEntry,
      completedRelativePaths: [],
      activeParticipantIndex: null,
      phase: PAGE_TRANSACTION_PHASES.PREPARED,
      mutationState: SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED,
      durability: SAFE_FILESYSTEM_DURABILITY_STATES.NOT_ATTEMPTED,
    });
    await this.publishRecord(root, prepared, safeFilesystem);
    await this.checkpoint("after_bundle_intent_publication", Object.freeze({ transactionId }));
    return this.continueBundle(prepared, root, safeFilesystem);
  }
}

module.exports = {
  PAGE_TRANSACTIONS_DIRECTORY,
  PAGE_TRANSACTION_PHASES,
  SafeSinglePageCommitError,
  SafeSinglePageCommitter,
  createBundleTransactionRecord,
  createPageTransactionRecord,
  requireCanonicalPagePath,
};
