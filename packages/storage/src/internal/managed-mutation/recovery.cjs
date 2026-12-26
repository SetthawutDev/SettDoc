/*
 * Purpose: Classifies interrupted operations from durable evidence and completes only proven transitions.
 * Used by:
 *   - packages/storage/src/safe-managed-mutation.cjs
 */
"use strict";
const {
  fs,
  path,
  SAFE_FILESYSTEM_DURABILITY_STATES,
  SAFE_FILESYSTEM_MUTATION_STATES,
  MANAGED_MUTATIONS_DIRECTORY,
  PHASES,
  evidence,
  nextRecord,
} = require("./shared.cjs");

module.exports = {
// Restart decisions must follow durable evidence; an uncertain or partial mutation cannot be
// promoted to a successful commit.
async recoverRecord(record, root, safeFilesystem) {
    if (record.operation === "authoritative_removal" && record.durability === "failed") {
      return Object.freeze({ status: "conflict", reason: "durability_failed", transactionId: record.transactionId });
    }
    if (record.phase === PHASES.MANIFEST_ADVANCED) {
      return Object.freeze({ status: "complete", operation: record.operation, transactionId: record.transactionId });
    }
    if (record.phase === PHASES.MUTATION_NOT_APPLIED) {
      if (record.operation === "authoritative_removal") {
        // A terminal proven-NOT_APPLIED attempt with no moved participants has
        // no recovery work. Its independent cleanup intent remains pending and
        // a later attempt must acquire fresh authority/object evidence.
        if (record.completedCount === 0) return Object.freeze({ status: "complete", transactionId: record.transactionId });
        if (!await this.priorManifestIsCurrent(record, root, safeFilesystem)) {
          return Object.freeze({ status: "conflict", reason: "stale_evidence", transactionId: record.transactionId });
        }
        for (let index = 0; index < record.participants.length; index += 1) {
          const expected = index < record.completedCount ? "applied" : "not_applied";
          if (await this.classifyParticipant(record.participants[index], root, safeFilesystem) !== expected) {
            return Object.freeze({ status: "conflict", reason: "ownership_changed", transactionId: record.transactionId });
          }
        }
        const resumed = nextRecord(record, { phase: PHASES.PREPARED, activeParticipantIndex: null,
          mutationState: SAFE_FILESYSTEM_MUTATION_STATES.APPLIED, durability: SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN });
        await this.publishRecord(root, resumed, safeFilesystem);
        return this.continueMutation(resumed, root, safeFilesystem);
      }
      return Object.freeze({ status: "not_applied", operation: record.operation, transactionId: record.transactionId });
    }
    if (record.phase === PHASES.MANIFEST_UNRESOLVED) {
      return this.finalizeManifest(record, root, safeFilesystem);
    }
    if (record.phase === PHASES.MUTATION_STARTED || record.phase === PHASES.MUTATION_UNKNOWN) {
      const participant = record.participants[record.activeParticipantIndex];
      const classified = await this.classifyParticipant(participant, root, safeFilesystem);
      if (classified !== "applied") {
        return this.terminalMutation(record, root, safeFilesystem, classified, {
          mutationState: SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN,
          durability: SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
        });
      }
      const progressed = nextRecord(record, {
        completedCount: record.completedCount + 1,
        activeParticipantIndex: null,
        phase: PHASES.PREPARED,
        mutationState: SAFE_FILESYSTEM_MUTATION_STATES.APPLIED,
        durability: SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
      });
      await this.publishRecord(root, progressed, safeFilesystem);
      return this.continueMutation(progressed, root, safeFilesystem);
    }
    if (record.phase === PHASES.PREPARED) return this.continueMutation(record, root, safeFilesystem);
    return this.finalizeManifest(record, root, safeFilesystem);
  },

// Restart decisions must follow durable evidence; an uncertain or partial mutation cannot be
// promoted to a successful commit.
async recover({ storageRoot }) {
    const root = await this.metadata.requireStorageRoot(storageRoot);
    await this.metadata.recover({ storageRoot: root });
    try {
      const names = await this.fs.readdir(path.join(root, MANAGED_MUTATIONS_DIRECTORY));
      if (names.length === 0) return Object.freeze([]);
    } catch (error) {
      if (error?.code === "ENOENT") return Object.freeze([]);
      throw error;
    }
    const safeFilesystem = await this.safeFilesystem(root);
    const transactions = await this.reconstruct(root, safeFilesystem);
    const results = [];
    for (const transaction of transactions) {
      results.push(await this.recoverRecord(transaction.latestRecord, root, safeFilesystem));
    }
    return Object.freeze(results);
  }
};
