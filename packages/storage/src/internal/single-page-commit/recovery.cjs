/*
 * Purpose: Classifies interrupted operations from durable evidence and completes only proven transitions.
 * Used by:
 *   - packages/storage/src/safe-single-page-commit.cjs
 */
"use strict";
const {
  SAFE_FILESYSTEM_DURABILITY_STATES,
  SAFE_FILESYSTEM_MUTATION_STATES,
  PAGE_TRANSACTION_PHASES,
  nextRecord,
  nextBundleRecord,
} = require("./shared.cjs");

module.exports = {
// Restart decisions must follow durable evidence; an uncertain or partial mutation cannot be
// promoted to a successful commit.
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
  },

// Restart decisions must follow durable evidence; an uncertain or partial mutation cannot be
// promoted to a successful commit.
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
  },

// Restart decisions must follow durable evidence; an uncertain or partial mutation cannot be
// promoted to a successful commit.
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
};
