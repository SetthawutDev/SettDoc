/*
 * Purpose: Executes checked managed-file operations and records uncertain or terminal outcomes.
 * Used by:
 *   - packages/storage/src/safe-managed-mutation.cjs
 */
"use strict";
const {
  path,
  SAFE_FILESYSTEM_DURABILITY_STATES,
  SAFE_FILESYSTEM_MUTATION_STATES,
  PHASES,
  MUTATION_VALUES,
  DURABILITY_VALUES,
  SafeManagedMutationError,
  requireIdentity,
  evidence,
  sameEvidence,
  sha256,
  entriesEqual,
  findEntry,
  nextRecord,
} = require("./shared.cjs");

module.exports = {
async classifyParticipant(participant, root, safeFilesystem) {
    const [source, destination] = await Promise.all([
      this.metadata.observeFile(root, participant.sourceRelativePath, safeFilesystem),
      this.metadata.observeFile(root, participant.destinationRelativePath, safeFilesystem),
    ]);
    const sourceMatches = sameEvidence(evidence(source), participant.expectedSourceEvidence);
    const destinationMatches = sameEvidence(evidence(destination), participant.expectedSourceEvidence);
    if (source === null && destinationMatches) return "applied";
    if (sourceMatches && destination === null) return "not_applied";
    return "unknown";
  },

async terminalMutation(record, root, safeFilesystem, classified, reported) {
    if (classified === "not_applied"
      && reported.mutationState !== SAFE_FILESYSTEM_MUTATION_STATES.APPLIED) {
      const stopped = nextRecord(record, {
        phase: PHASES.MUTATION_NOT_APPLIED,
        mutationState: SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED,
        durability: SAFE_FILESYSTEM_DURABILITY_STATES.NOT_ATTEMPTED,
      });
      await this.publishRecord(root, stopped, safeFilesystem);
      return Object.freeze({
        status: "conflict",
        reason: "managed_mutation_not_applied",
        transactionId: record.transactionId,
      });
    }
    const unknown = record.phase === PHASES.MUTATION_UNKNOWN ? record : nextRecord(record, {
      phase: PHASES.MUTATION_UNKNOWN,
      mutationState: SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN,
      durability: SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
    });
    if (unknown !== record) await this.publishRecord(root, unknown, safeFilesystem);
    return Object.freeze({
      status: "conflict",
      reason: "ambiguous_managed_mutation",
      transactionId: record.transactionId,
    });
  },

async continueMutation(record, root, safeFilesystem) {
    let current = record;
    for (let index = 0; index < current.completedCount; index += 1) {
      if (await this.classifyParticipant(current.participants[index], root, safeFilesystem) !== "applied") {
        return this.terminalMutation(current, root, safeFilesystem, "unknown", {
          mutationState: SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN,
          durability: SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
        });
      }
    }
    while (current.completedCount < current.participants.length) {
      if (!await this.priorManifestIsCurrent(current, root, safeFilesystem)) {
        return this.terminalMutation(current, root, safeFilesystem, "unknown", {
          mutationState: SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN,
          durability: SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
        });
      }
      const index = current.completedCount;
      const participant = current.participants[index];
      const initial = await this.classifyParticipant(participant, root, safeFilesystem);
      if (initial !== "not_applied") {
        return this.terminalMutation(current, root, safeFilesystem, initial, {
          mutationState: SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN,
          durability: SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
        });
      }
      const started = nextRecord(current, {
        phase: PHASES.MUTATION_STARTED,
        activeParticipantIndex: index,
        mutationState: SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN,
        durability: SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
      });
      await this.publishRecord(root, started, safeFilesystem);
      await this.checkpoint("before_managed_mutation", {
        transactionId: current.transactionId,
        participantIndex: index,
        operation: current.operation,
      });
      let reported;
      try {
        const result = await safeFilesystem.moveExclusive(
          participant.sourceRelativePath,
          participant.destinationRelativePath,
          { source: participant.expectedSourceEvidence.identity, destination: null },
        );
        reported = { mutationState: result.mutationState, durability: result.durability };
      } catch (error) {
        reported = {
          mutationState: MUTATION_VALUES.has(error?.mutationState)
            ? error.mutationState : SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN,
          durability: DURABILITY_VALUES.has(error?.durability)
            ? error.durability : SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
        };
      }
      await this.checkpoint("after_managed_mutation", {
        transactionId: current.transactionId,
        participantIndex: index,
        operation: current.operation,
        mutationState: reported.mutationState,
      });
      const classified = await this.classifyParticipant(participant, root, safeFilesystem);
      if (classified !== "applied"
        || reported.mutationState === SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED) {
        return this.terminalMutation(started, root, safeFilesystem, classified, reported);
      }
      current = nextRecord(started, {
        completedCount: index + 1,
        activeParticipantIndex: null,
        phase: PHASES.PREPARED,
        mutationState: SAFE_FILESYSTEM_MUTATION_STATES.APPLIED,
        durability: reported.mutationState === SAFE_FILESYSTEM_MUTATION_STATES.APPLIED
          ? reported.durability : SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
      });
      await this.publishRecord(root, current, safeFilesystem);
      if (current.operation === "authoritative_removal" && current.durability === "failed") {
        return Object.freeze({ status: "conflict", reason: "durability_failed", transactionId: current.transactionId });
      }
    }
    const applied = nextRecord(current, {
      phase: PHASES.MUTATION_APPLIED,
      mutationState: SAFE_FILESYSTEM_MUTATION_STATES.APPLIED,
      durability: SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
      activeParticipantIndex: null,
    });
    await this.publishRecord(root, applied, safeFilesystem);
    return this.finalizeManifest(applied, root, safeFilesystem);
  },};
