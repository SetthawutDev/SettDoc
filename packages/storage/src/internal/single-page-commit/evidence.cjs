/*
 * Purpose: Compares observations with journal evidence before classifying a mutation as applied.
 * Used by:
 *   - packages/storage/src/safe-single-page-commit.cjs
 */
"use strict";
const { evidenceFromObservation, sameEvidence, evidenceMatches } = require("./shared.cjs");

module.exports = {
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
  },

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
  },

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
  },

async manifestTransaction(record, root) {
    const transactions = await this.metadata.reconstruct({ storageRoot: root });
    return transactions.find((item) => item.transactionId === record.manifestTransactionId) || null;
  }
};
