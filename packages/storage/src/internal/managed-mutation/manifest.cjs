/*
 * Purpose: Builds and publishes managed-mutation manifest changes against the validated prior state.
 * Used by:
 *   - packages/storage/src/safe-managed-mutation.cjs
 */
"use strict";
const {
  SAFE_FILESYSTEM_MUTATION_STATES,
  validateManifest,
  PHASES,
  SafeManagedMutationError,
  evidence,
  sameEvidence,
  serializeJson,
  sha256,
  entriesEqual,
  findEntry,
  nextRecord,
} = require("./shared.cjs");

module.exports = {
async priorManifestIsCurrent(record, root, safeFilesystem) {
    const manifest = await this.metadata.observeManifest(root, safeFilesystem);
    return sameEvidence(evidence(manifest), record.expectedPriorManifestEvidence);
  },

buildNextManifest(record, current) {
    if (!entriesEqual(findEntry(current, record.projectId, record.pageId), record.previousEntry)) {
      throw new SafeManagedMutationError("STALE_AUTHORITY", "Managed ownership changed.");
    }
    if (record.operation === "relocation") {
      return {
        ...current,
        pages: [
          ...current.pages.filter((entry) => entry.projectId !== record.projectId || entry.pageId !== record.pageId),
          record.nextEntry,
        ],
      };
    }
    const project = (current.projects || []).find((item) => item.projectId === record.projectId);
    if (record.operation === "project_cleanup") {
      if (project && project.rootPageId !== record.authority.rootPageId) {
        throw new SafeManagedMutationError("STALE_AUTHORITY", "Project cleanup authority changed.");
      }
      return {
        ...current,
        pages: current.pages.filter((entry) => entry.projectId !== record.projectId || entry.pageId !== record.pageId),
        projects: (current.projects || []).map((item) => item.projectId === record.projectId
          ? { ...item, content: item.content.filter((page) => page.pageId !== record.pageId) }
          : item),
      };
    }
    if (!project
      || project.rootPageId !== record.authority.rootPageId
      || project.lastFullReconciliationAt !== record.authority.completedAt
      || project.fullReconciliationGeneration !== record.authority.generation
      || project.lastHierarchyDiscovery?.complete !== true
      || project.lastHierarchyDiscovery.completedAt !== record.authority.completedAt
      || project.authoritativeHierarchy.some((page) => page.pageId === record.pageId)) {
      throw new SafeManagedMutationError("STALE_AUTHORITY", "Removal authority changed.");
    }
    return {
      ...current,
      pages: current.pages.filter((entry) => entry.projectId !== record.projectId || entry.pageId !== record.pageId),
      projects: (current.projects || []).map((item) => item.projectId === record.projectId
        ? { ...item, content: item.content.filter((page) => page.pageId !== record.pageId) }
        : item),
    };
  },

async manifestTransaction(record, root, safeFilesystem) {
    if (record.operation === "project_cleanup") {
      // Cleanup already recovered the complete journal under the project/run
      // locks. Revalidate this transaction's full chain, not all prior history.
      const directory = this.metadata.transactionDirectory(record.manifestTransactionId);
      const inspected = await safeFilesystem.inspectEntry(directory);
      if (!inspected.exists) return null;
      if (inspected.type !== "directory") {
        throw new SafeManagedMutationError("INVALID_TRANSACTION", "A transaction container is unsafe.");
      }
      const records = await this.metadata.readTransactionRecords(root, record.manifestTransactionId, safeFilesystem);
      return records.length > 0 ? { transactionId: record.manifestTransactionId, latestRecord: records.at(-1) } : null;
    }
    const all = await this.metadata.reconstruct({ storageRoot: root });
    return all.find((item) => item.transactionId === record.manifestTransactionId) || null;
  },

// Order journal and manifest changes around the checked mutation so a restart can distinguish
// intent from completed publication.
async finalizeManifest(record, root, safeFilesystem) {
    for (const participant of record.participants) {
      if (await this.classifyParticipant(participant, root, safeFilesystem) !== "applied") {
        return this.markManifestUnresolved(record, root, safeFilesystem, "managed_state_changed");
      }
    }
    if (record.operation === "authoritative_removal") {
      await this.metadata.syncMutationDirectories(root, record.participants.flatMap((p) =>
        [p.sourceRelativePath, p.destinationRelativePath]), safeFilesystem);
    }
    let transaction = await this.manifestTransaction(record, root, safeFilesystem);
    if (!transaction) {
      const current = await this.metadata.observeManifest(root, safeFilesystem);
      if (!sameEvidence(evidence(current), record.expectedPriorManifestEvidence)) {
        return this.markManifestUnresolved(record, root, safeFilesystem, "manifest_authority_changed");
      }
      const nextManifest = this.buildNextManifest(record, current.manifest);
      validateManifest(nextManifest);
      if (sha256(serializeJson(nextManifest)) !== record.nextManifestSha256) {
        throw new SafeManagedMutationError("INVALID_TRANSACTION", "Next manifest evidence is invalid.");
      }
      await this.checkpoint("before_managed_manifest_publication", { transactionId: record.transactionId });
      const publication = await this.metadata.publishManifest({
        storageRoot: root,
        transactionId: record.manifestTransactionId,
        projectId: record.projectId,
        pageId: record.pageId,
        ownershipGeneration: record.ownershipGeneration,
        manifest: nextManifest,
      });
      if (publication.status !== "applied" || (record.operation === "authoritative_removal" && publication.durability === "failed")) {
        return this.markManifestUnresolved(record, root, safeFilesystem, "manifest_not_advanced");
      }
      transaction = await this.manifestTransaction(record, root, safeFilesystem);
    }
    const active = await this.metadata.observeManifest(root, safeFilesystem);
    if (!transaction || transaction.latestRecord.phase !== "manifest_advanced"
      || active?.sha256 !== record.nextManifestSha256) {
      return this.markManifestUnresolved(record, root, safeFilesystem, "manifest_not_advanced");
    }
    const advanced = nextRecord(record, {
      phase: PHASES.MANIFEST_ADVANCED,
      mutationState: SAFE_FILESYSTEM_MUTATION_STATES.APPLIED,
      activeParticipantIndex: null,
    });
    await this.publishRecord(root, advanced, safeFilesystem);
    return Object.freeze({
      status: record.operation !== "relocation" ? "removed" : "committed",
      operation: record.operation,
      projectId: record.projectId,
      pageId: record.pageId,
      filesRemoved: record.operation !== "relocation" ? record.participants.length : undefined,
      generatedHash: record.nextEntry?.generatedHash,
      transactionId: record.transactionId,
    });
  },

async markManifestUnresolved(record, root, safeFilesystem, reason) {
    if (record.phase !== PHASES.MANIFEST_UNRESOLVED) {
      const unresolved = nextRecord(record, {
        phase: PHASES.MANIFEST_UNRESOLVED,
        mutationState: SAFE_FILESYSTEM_MUTATION_STATES.APPLIED,
        activeParticipantIndex: null,
      });
      await this.publishRecord(root, unresolved, safeFilesystem);
    }
    return Object.freeze({ status: "conflict", reason, transactionId: record.transactionId });
  }
};
