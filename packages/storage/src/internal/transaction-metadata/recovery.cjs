/*
 * Purpose: Classifies interrupted operations from durable evidence and completes only proven transitions.
 * Used by:
 *   - packages/storage/src/safe-transaction-metadata.cjs
 */
"use strict";
const {
  SAFE_FILESYSTEM_DURABILITY_STATES,
  SAFE_FILESYSTEM_MUTATION_STATES,
  TRANSACTION_PHASES,
  nextRecord,
} = require("./shared.cjs");

module.exports = {
// Restart decisions must follow durable evidence; an uncertain or partial mutation cannot be
// promoted to a successful commit.
async recoverRecord(root, latest, safeFilesystem) {
    if (latest.phase === TRANSACTION_PHASES.MANIFEST_ADVANCED) {
      return Object.freeze({ status: "complete", transactionId: latest.transactionId });
    }
    if (latest.phase === TRANSACTION_PHASES.MUTATION_NOT_APPLIED) {
      return Object.freeze({ status: "not_applied", transactionId: latest.transactionId });
    }

    const classified = await this.classifyManifest(latest, root, safeFilesystem);
    if (classified === "unknown") {
      if (latest.phase === TRANSACTION_PHASES.PREPARED) {
        const unknown = nextRecord(
          latest,
          TRANSACTION_PHASES.MUTATION_UNKNOWN,
          SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN,
          SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
        );
        await this.publishRecordLocked(root, unknown, safeFilesystem);
      }
      return Object.freeze({ status: "unresolved", transactionId: latest.transactionId });
    }
    if (classified === "not_applied") {
      if (latest.phase === TRANSACTION_PHASES.MUTATION_APPLIED) {
        return Object.freeze({ status: "unresolved", transactionId: latest.transactionId });
      }
      const notApplied = nextRecord(
        latest,
        TRANSACTION_PHASES.MUTATION_NOT_APPLIED,
        SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED,
        SAFE_FILESYSTEM_DURABILITY_STATES.NOT_ATTEMPTED,
      );
      await this.publishRecordLocked(root, notApplied, safeFilesystem);
      return Object.freeze({ status: "not_applied", transactionId: latest.transactionId });
    }

    let applied = latest;
    if (latest.phase !== TRANSACTION_PHASES.MUTATION_APPLIED) {
      applied = nextRecord(
        latest,
        TRANSACTION_PHASES.MUTATION_APPLIED,
        SAFE_FILESYSTEM_MUTATION_STATES.APPLIED,
        SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
      );
      await this.publishRecordLocked(root, applied, safeFilesystem);
    }
    if (!await this.verifyAppliedManifest(applied, root, safeFilesystem)) {
      return Object.freeze({ status: "unresolved", transactionId: latest.transactionId });
    }
    const advanced = nextRecord(
      applied,
      TRANSACTION_PHASES.MANIFEST_ADVANCED,
      SAFE_FILESYSTEM_MUTATION_STATES.APPLIED,
      applied.durability,
    );
    await this.publishRecordLocked(root, advanced, safeFilesystem);
    return Object.freeze({ status: "recovered", transactionId: latest.transactionId });
  },

// Restart decisions must follow durable evidence; an uncertain or partial mutation cannot be
// promoted to a successful commit.
async recover({ storageRoot }) {
    const root = await this.requireStorageRoot(storageRoot);
    const safeFilesystem = await this.safeFilesystem(root);
    const reconstructed = await this.reconstruct({ storageRoot: root });
    const results = [];
    for (const transaction of reconstructed) {
      results.push(await this.recoverRecord(root, transaction.latestRecord, safeFilesystem));
    }
    return Object.freeze(results);
  }
};
