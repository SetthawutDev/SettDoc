/*
 * Purpose: Executes ordered bundle participants and preserves uncertain outcomes for restart recovery.
 * Used by:
 *   - packages/storage/src/safe-single-page-commit.cjs
 */
"use strict";
const {
  SAFE_FILESYSTEM_DURABILITY_STATES,
  SAFE_FILESYSTEM_MUTATION_STATES,
  PAGE_TRANSACTION_PHASES,
  MUTATION_VALUES,
  DURABILITY_VALUES,
  evidenceMatches,
  nextBundleRecord,
} = require("./shared.cjs");

module.exports = {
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
  },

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
};
