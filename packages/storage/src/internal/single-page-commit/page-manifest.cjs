/*
 * Purpose: Advances committed page ownership only after native mutation evidence has been reconciled.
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
  nextRecord,
  withEntry,
} = require("./shared.cjs");

module.exports = {
// Order journal and manifest changes around the checked mutation so a restart can distinguish
// intent from completed publication.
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
};
