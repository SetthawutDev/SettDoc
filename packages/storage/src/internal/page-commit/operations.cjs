/*
 * Purpose: Routes page, bundle, conflict, relocation, retirement, and recovery requests through writer ownership and safe adapters.
 * Used by:
 *   - packages/storage/src/safe-page-commit.cjs
 */
"use strict";
const {
  SafePageCommitError,
  normalizeRelativePath,
  snapshotCandidate,
  findEntry,
  conflictIdentityMatches,
  withEntry,
  snapshotRemovalCandidate,
  snapshotBundle,
  snapshotConflictDecision,
} = require("./shared.cjs");

module.exports = {
async commit(input) {
    if (Object.hasOwn(input, "assetPlan") || Object.hasOwn(input, "assetCandidates")) {
      return this.commitBundle(input);
    }
    if (!this.safeSinglePageCommitter && !this.allowLegacyUnsafeMutationForTests) {
      throw new SafePageCommitError(
        "SAFE_FILESYSTEM_REQUIRED",
        "Single-page create/replace requires the 12A1 SafeFilesystem dependency.",
      );
    }
    const { storageRoot, candidate } = input;
    const root = await this.requireStorageRoot(storageRoot);
    if (this.safeSinglePageCommitter) {
      const { requireCanonicalPagePath } = require("../../safe-single-page-commit.cjs");
      requireCanonicalPagePath(candidate?.targetRelativePath);
    }
    const proposed = snapshotCandidate(candidate);

    return this.withProjectLock(root, async () => {
      const recovery = await this.recoverLocked(root);
      if (recovery.status === "conflict") return recovery;
      if (this.safeSinglePageCommitter) {
        return this.safeSinglePageCommitter.commit({ storageRoot: root, candidate: proposed });
      }
      return this.commitLocked(root, proposed);
    });
  },

async commitBundle({ storageRoot, candidate, assetPlan, assetCandidates, ownershipEvidence = null }) {
    if (!this.safeSinglePageCommitter && !this.allowLegacyUnsafeMutationForTests) {
      throw new SafePageCommitError(
        "SAFE_FILESYSTEM_REQUIRED",
        "Page-and-asset bundle mutation requires the 12A1 SafeFilesystem dependency.",
      );
    }
    if (this.safeSinglePageCommitter) {
      const { requireCanonicalPagePath } = require("../../safe-single-page-commit.cjs");
      requireCanonicalPagePath(candidate?.targetRelativePath);
      requireCanonicalPagePath(assetPlan?.pageRelativeMarkdownPath);
      for (const asset of assetPlan?.assets || []) {
        requireCanonicalPagePath(asset.targetRelativePath);
      }
      for (const asset of assetCandidates || []) {
        requireCanonicalPagePath(asset.targetRelativePath);
      }
    }
    const root = await this.requireStorageRoot(storageRoot);
    const proposed = snapshotBundle(candidate, assetPlan, assetCandidates);

    return this.withProjectLock(root, async () => {
      const recovery = await this.recoverLocked(root);
      if (recovery.status === "conflict") return recovery;
      if (this.safeSinglePageCommitter) {
        return this.safeSinglePageCommitter.commitBundleAfterRecovery({ storageRoot: root, bundle: proposed, ownershipEvidence });
      }
      return this.commitBundleLocked(root, proposed);
    });
  },

async recordConflict({ storageRoot, projectId, pageId }) {
    const root = await this.requireStorageRoot(storageRoot);
    if (typeof projectId !== "string" || !projectId
      || typeof pageId !== "string" || !pageId) {
      throw new SafePageCommitError("INVALID_CONFLICT_DECISION", "Stable conflict identities are required.");
    }
    return this.withProjectLock(root, async () => {
      const recovery = await this.recoverLocked(root);
      if (recovery.status === "conflict") return recovery;
      const manifest = await this.loadManifest(root);
      const entry = findEntry(manifest, projectId, pageId);
      if (!entry) return { status: "stale_conflict", projectId, pageId };
      if (entry.conflict) {
        return {
          status: "conflict_recorded",
          projectId,
          pageId,
          conflict: entry.conflict,
        };
      }
      const conflict = await this.captureConflictState(root, entry, "unresolved");
      await this.saveManifest(root, withEntry(manifest, { ...entry, conflict }));
      return { status: "conflict_recorded", projectId, pageId, conflict };
    });
  },

async deferConflict({ storageRoot, decision }) {
    const proposed = snapshotConflictDecision(decision);
    const root = await this.requireStorageRoot(storageRoot);
    const manifest = await this.loadManifest(root);
    const entry = findEntry(manifest, proposed.projectId, proposed.pageId);
    if (!entry || !conflictIdentityMatches(entry.conflict, proposed.conflict)) {
      return { status: "stale_conflict", projectId: proposed.projectId, pageId: proposed.pageId };
    }
    return { status: "deferred", projectId: proposed.projectId, pageId: proposed.pageId };
  },

async keepLocal({ storageRoot, decision }) {
    const proposed = snapshotConflictDecision(decision);
    return this.withSyncRunLock(storageRoot, (root) => this.withProjectLock(root, async () => {
      const recovery = await this.recoverLocked(root);
      if (recovery.status === "conflict") return recovery;
      const manifest = await this.loadManifest(root);
      const entry = findEntry(manifest, proposed.projectId, proposed.pageId);
      if (!entry || !conflictIdentityMatches(entry.conflict, proposed.conflict)) {
        return { status: "stale_conflict", projectId: proposed.projectId, pageId: proposed.pageId };
      }
      if (entry.conflict.state === "keep_local") {
        return { status: "kept_local", projectId: proposed.projectId, pageId: proposed.pageId };
      }
      const nextEntry = {
        ...entry,
        conflict: { ...entry.conflict, state: "keep_local" },
      };
      await this.saveManifest(root, withEntry(manifest, nextEntry));
      return { status: "kept_local", projectId: proposed.projectId, pageId: proposed.pageId };
    }));
  },

async replaceConflictBundle({
    storageRoot,
    decision,
    candidate,
    assetPlan,
    assetCandidates,
  }) {
    const proposedDecision = snapshotConflictDecision(decision);
    const bundle = snapshotBundle(candidate, assetPlan, assetCandidates);
    if (bundle.page.projectId !== proposedDecision.projectId
      || bundle.page.pageId !== proposedDecision.pageId) {
      throw new SafePageCommitError(
        "INVALID_CONFLICT_DECISION",
        "The replacement candidate does not match the conflict identity.",
      );
    }
    if (!this.safeSinglePageCommitter && !this.allowLegacyUnsafeMutationForTests) {
      throw new SafePageCommitError(
        "SAFE_FILESYSTEM_REQUIRED",
        "Conflict replacement requires the SafeFilesystem dependency.",
      );
    }
    return this.withSyncRunLock(storageRoot, (root) => this.withProjectLock(root, async () => {
      const recovery = await this.recoverLocked(root);
      if (recovery.status === "conflict") return recovery;
      if (this.safeSinglePageCommitter) {
        return this.safeSinglePageCommitter.commitBundle({
          storageRoot: root,
          bundle,
          conflictDecision: proposedDecision,
        });
      }
      return this.commitBundleLocked(root, bundle, { conflictDecision: proposedDecision });
    }));
  },

async relocatePage({ storageRoot, projectId, pageId, targetRelativePath, ownershipEvidence = null }) {
    if (!this.safeManagedMutationCommitter && !this.allowLegacyUnsafeMutationForTests) {
      throw new SafePageCommitError(
        "SAFE_FILESYSTEM_REQUIRED",
        "Page relocation requires the SafeFilesystem dependency.",
      );
    }
    const root = await this.requireStorageRoot(storageRoot);
    if (typeof projectId !== "string" || !projectId
      || typeof pageId !== "string" || !pageId) {
      throw new SafePageCommitError("INVALID_CANDIDATE", "Stable project and page identities are required.");
    }
    const target = normalizeRelativePath(targetRelativePath);
    return this.withProjectLock(root, async () => {
      const recovery = await this.recoverLocked(root);
      if (recovery.status === "conflict") return recovery;
      return this.relocatePageLocked(root, { projectId, pageId, targetRelativePath: target, ownershipEvidence });
    });
  },

async removeManagedPage({ storageRoot, candidate, ownershipEvidence = null }) {
    if (!this.safeManagedMutationCommitter && !this.allowLegacyUnsafeMutationForTests) {
      throw new SafePageCommitError(
        "SAFE_FILESYSTEM_REQUIRED",
        "Managed removal requires the SafeFilesystem dependency.",
      );
    }
    const proposed = snapshotRemovalCandidate(candidate);
    return this.withSyncRunLock(storageRoot, (root) => this.withProjectLock(root, async () => {
      const recovery = await this.recoverLocked(root);
      if (recovery.status === "conflict") return recovery;
      if (recovery.operation === "managed_removal"
        && recovery.projectId === proposed.projectId
        && recovery.pageId === proposed.pageId
        && recovery.status === "recovered") {
        return recovery;
      }
      return this.removeManagedPageLocked(root, proposed, ownershipEvidence);
    }));
  },

async cleanupProject({ storageRoot, projectId, rootPageId }) {
    if (!this.safeManagedMutationCommitter) {
      throw new SafePageCommitError("SAFE_FILESYSTEM_REQUIRED", "Project cleanup requires SafeFilesystem.");
    }
    return this.withSyncRunLock(storageRoot, (root) => this.withProjectLock(root, async () => {
      const recovery = await this.recoverLocked(root);
      if (recovery.status === "conflict") throw new SafePageCommitError("RECOVERY_REQUIRED", "Project cleanup requires recovery.");
      return this.safeManagedMutationCommitter.cleanupProject({ storageRoot: root, projectId, rootPageId });
    }));
  },

async recover(storageRoot) {
    const root = await this.requireStorageRoot(storageRoot);
    return this.withProjectLock(root, () => this.recoverLocked(root));
  }
};
