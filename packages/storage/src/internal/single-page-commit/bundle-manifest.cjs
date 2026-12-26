/*
 * Purpose: Advances the manifest only when the ordered bundle participant evidence proves a coherent result.
 * Used by:
 *   - packages/storage/src/safe-single-page-commit.cjs
 */
"use strict";
const {
  SAFE_FILESYSTEM_MUTATION_STATES,
  PAGE_TRANSACTION_PHASES,
  SafeSinglePageCommitError,
  sha256,
  serializeJson,
  evidenceFromObservation,
  sameEvidence,
  evidenceMatches,
  nextBundleRecord,
  withEntry,
} = require("./shared.cjs");

module.exports = {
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
  },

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
};
