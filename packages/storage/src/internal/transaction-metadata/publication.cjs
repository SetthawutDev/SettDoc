/*
 * Purpose: Performs the prepared managed operation only after recovery has admitted the writer.
 * Used by:
 *   - packages/storage/src/safe-transaction-metadata.cjs
 */
"use strict";
const {
  SAFE_FILESYSTEM_DURABILITY_STATES,
  SAFE_FILESYSTEM_MUTATION_STATES,
  TRANSACTION_SCHEMA_VERSION,
  QUARANTINE_DIRECTORY,
  MANIFEST_RELATIVE_PATH,
  TRANSACTION_PHASES,
  MUTATION_VALUES,
  DURABILITY_VALUES,
  SafeTransactionMetadataError,
  requireIdentityString,
  requireSafeComponent,
  createTransactionRecord,
  nextRecord,
  serializeJson,
  sameEvidence,
  recordEvidence,
  validateManifestForPublication,
} = require("./shared.cjs");

module.exports = {
async observeManifest(root, safeFilesystem) {
    const observation = await this.observeFile(root, MANIFEST_RELATIVE_PATH, safeFilesystem);
    if (!observation) return null;
    let manifest;
    try {
      manifest = JSON.parse(observation.bytes.toString("utf8"));
      validateManifestForPublication(manifest);
    } catch {
      throw new SafeTransactionMetadataError(
        "UNEXPECTED_MANIFEST",
        "The existing manifest is malformed or unsupported.",
      );
    }
    return Object.freeze({ ...observation, manifest });
  },

async classifyManifest(record, root, safeFilesystem) {
    const [active, captured] = await Promise.all([
      this.observeFile(root, record.paths.manifestRelativePath, safeFilesystem),
      this.observeFile(root, record.paths.candidateRelativePath, safeFilesystem),
    ]);
    const activeIsCandidate = sameEvidence(recordEvidence(active), record.candidateEvidence);
    const capturedIsCandidate = sameEvidence(recordEvidence(captured), record.candidateEvidence);

    if (record.operation === "manifest_create") {
      if (activeIsCandidate && captured === null) return "applied";
      if (capturedIsCandidate && !activeIsCandidate) return "not_applied";
      return "unknown";
    }

    const activeIsPrior = sameEvidence(recordEvidence(active), record.expectedPriorEvidence);
    const capturedIsPrior = sameEvidence(recordEvidence(captured), record.expectedPriorEvidence);
    if (activeIsCandidate && capturedIsPrior) return "applied";
    if (activeIsPrior && capturedIsCandidate) return "not_applied";
    return "unknown";
  },

async verifyAppliedManifest(record, root, safeFilesystem) {
    await this.checkpoint("during_manifest_verification", Object.freeze({
      transactionId: record.transactionId,
    }));
    if (await this.classifyManifest(record, root, safeFilesystem) !== "applied") return false;
    const active = await this.observeManifest(root, safeFilesystem);
    return sameEvidence(recordEvidence(active), record.candidateEvidence);
  },

// Order journal and manifest changes around the checked mutation so a restart can distinguish
// intent from completed publication.
async finalizeManifestOutcome(root, record, reported, safeFilesystem) {
    const classified = await this.classifyManifest(record, root, safeFilesystem);
    let outcomeRecord;

    if (reported.mutationState === SAFE_FILESYSTEM_MUTATION_STATES.APPLIED) {
      outcomeRecord = nextRecord(
        record,
        TRANSACTION_PHASES.MUTATION_APPLIED,
        SAFE_FILESYSTEM_MUTATION_STATES.APPLIED,
        reported.durability,
      );
    } else if (reported.mutationState === SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED) {
      outcomeRecord = nextRecord(
        record,
        TRANSACTION_PHASES.MUTATION_NOT_APPLIED,
        SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED,
        SAFE_FILESYSTEM_DURABILITY_STATES.NOT_ATTEMPTED,
      );
    } else if (classified === "applied") {
      outcomeRecord = nextRecord(
        record,
        TRANSACTION_PHASES.MUTATION_APPLIED,
        SAFE_FILESYSTEM_MUTATION_STATES.APPLIED,
        SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
      );
    } else if (classified === "not_applied") {
      outcomeRecord = nextRecord(
        record,
        TRANSACTION_PHASES.MUTATION_NOT_APPLIED,
        SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED,
        SAFE_FILESYSTEM_DURABILITY_STATES.NOT_ATTEMPTED,
      );
    } else {
      outcomeRecord = nextRecord(
        record,
        TRANSACTION_PHASES.MUTATION_UNKNOWN,
        SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN,
        SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
      );
    }

    await this.publishRecordLocked(root, outcomeRecord, safeFilesystem);

    if (outcomeRecord.phase === TRANSACTION_PHASES.MUTATION_NOT_APPLIED) {
      return Object.freeze({
        status: "not_applied",
        transactionId: record.transactionId,
        mutationState: "not_applied",
        durability: "not_attempted",
        candidateRelativePath: record.paths.candidateRelativePath,
      });
    }
    if (outcomeRecord.phase === TRANSACTION_PHASES.MUTATION_UNKNOWN
      || classified !== "applied"
      || !await this.verifyAppliedManifest(outcomeRecord, root, safeFilesystem)) {
      return Object.freeze({
        status: "unresolved",
        transactionId: record.transactionId,
        mutationState: outcomeRecord.mutationState,
        durability: outcomeRecord.durability,
        candidateRelativePath: record.paths.candidateRelativePath,
      });
    }

    const advanced = nextRecord(
      outcomeRecord,
      TRANSACTION_PHASES.MANIFEST_ADVANCED,
      SAFE_FILESYSTEM_MUTATION_STATES.APPLIED,
      outcomeRecord.durability,
    );
    await this.publishRecordLocked(root, advanced, safeFilesystem);
    return Object.freeze({
      status: "applied",
      transactionId: record.transactionId,
      mutationState: "applied",
      durability: outcomeRecord.durability,
      capturedRelativePath: record.operation === "manifest_replace"
        ? record.paths.candidateRelativePath
        : null,
      reconciled: reported.mutationState === SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN,
    });
  },

// Order journal and manifest changes around the checked mutation so a restart can distinguish
// intent from completed publication.
async publishManifest(input) {
    const transactionId = requireSafeComponent(
      input.transactionId || this.randomId(),
      "transactionId",
    );
    const projectId = requireIdentityString(input.projectId, "projectId");
    const pageId = requireIdentityString(input.pageId ?? null, "pageId", true);
    const ownershipGeneration = requireIdentityString(
      input.ownershipGeneration ?? null,
      "ownershipGeneration",
      true,
    );
    const manifest = validateManifestForPublication(input.manifest);
    // Explicit bytes support byte-exact metadata restore, including legacy
    // whitespace. They must describe the already validated manifest; this does
    // not grant publication authority to arbitrary snapshot bytes.
    const serializedManifest = input.manifestBytes === undefined
      ? serializeJson(manifest) : Buffer.from(input.manifestBytes);
    try {
      const parsed = validateManifestForPublication(JSON.parse(serializedManifest.toString("utf8")));
      if (JSON.stringify(parsed) !== JSON.stringify(manifest)) throw new Error("mismatch");
    } catch {
      throw new SafeTransactionMetadataError("INVALID_MANIFEST", "Restore bytes do not match the manifest.");
    }
    const root = await this.requireStorageRoot(input.storageRoot);
    const safeFilesystem = await this.safeFilesystem(root);
    await this.ensureLayout(root, safeFilesystem, transactionId);

    const candidateRelativePath = `${QUARANTINE_DIRECTORY}/${transactionId}-manifest.json`;
    const candidate = await this.writeExclusiveSynced(
      root,
      candidateRelativePath,
      serializedManifest,
      safeFilesystem,
    );
    const prior = await this.observeManifest(root, safeFilesystem);
    const operation = prior ? "manifest_replace" : "manifest_create";
    const prepared = createTransactionRecord({
      schemaVersion: TRANSACTION_SCHEMA_VERSION,
      transactionId,
      recordSequence: 1,
      operation,
      projectId,
      pageId,
      ownershipGeneration,
      paths: {
        manifestRelativePath: MANIFEST_RELATIVE_PATH,
        candidateRelativePath,
      },
      expectedPriorEvidence: recordEvidence(prior),
      candidateEvidence: recordEvidence(candidate),
      phase: TRANSACTION_PHASES.PREPARED,
      mutationState: SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED,
      durability: SAFE_FILESYSTEM_DURABILITY_STATES.NOT_ATTEMPTED,
    });
    await this.publishRecordLocked(root, prepared, safeFilesystem);
    await this.checkpoint("after_transaction_intent_publication", Object.freeze({ transactionId }));

    const current = await this.observeManifest(root, safeFilesystem);
    if ((prior === null && current !== null)
      || (prior !== null && !sameEvidence(recordEvidence(current), recordEvidence(prior)))) {
      return this.finalizeManifestOutcome(root, prepared, {
        mutationState: SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED,
        durability: SAFE_FILESYSTEM_DURABILITY_STATES.NOT_ATTEMPTED,
      }, safeFilesystem);
    }

    await this.checkpoint("before_manifest_mutation", Object.freeze({ transactionId }));
    let reported;
    try {
      const result = operation === "manifest_create"
        ? await safeFilesystem.publishExclusive(candidateRelativePath, MANIFEST_RELATIVE_PATH)
        : await safeFilesystem.exchangeEntries(candidateRelativePath, MANIFEST_RELATIVE_PATH);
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

    await this.checkpoint("after_manifest_mutation", Object.freeze({
      transactionId,
      mutationState: reported.mutationState,
    }));
    if (reported.mutationState === SAFE_FILESYSTEM_MUTATION_STATES.APPLIED) {
      await this.checkpoint("after_native_applied_before_record", Object.freeze({ transactionId }));
    }

    return this.finalizeManifestOutcome(root, prepared, reported, safeFilesystem);
  }
};
