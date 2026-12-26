/*
 * Purpose: Captures and compares legacy conflict evidence before a user decision can authorize replacement.
 * Used by:
 *   - packages/storage/src/safe-page-commit.cjs
 */
"use strict";
const { SafePageCommitError, manifestAssets } = require("./shared.cjs");

module.exports = {
async captureConflictState(root, entry, state) {
    if (!entry?.ownershipId) {
      throw new SafePageCommitError(
        "INVALID_MANIFEST",
        "A conflicted page must have a stable ownership identity.",
      );
    }
    await this.assertSafeExistingPath(root, entry.targetRelativePath);
    const observedAssets = [];
    for (const asset of manifestAssets(entry)) {
      await this.assertSafeExistingPath(root, asset.targetRelativePath);
      observedAssets.push({
        referenceId: asset.referenceId,
        targetRelativePath: asset.targetRelativePath,
        observedLocalHash: await this.hashManagedFile(
          this.resolveTarget(root, asset.targetRelativePath),
        ),
      });
    }
    return {
      state,
      ownershipId: entry.ownershipId,
      generatedHash: entry.generatedHash,
      observedLocalHash: await this.hashManagedFile(
        this.resolveTarget(root, entry.targetRelativePath),
      ),
      observedAssets,
    };
  },

async conflictFilesStillMatch(root, entry, conflict) {
    await this.assertSafeExistingPath(root, entry.targetRelativePath);
    if (await this.hashManagedFile(this.resolveTarget(root, entry.targetRelativePath))
      !== conflict.observedLocalHash) return false;
    for (const asset of conflict.observedAssets) {
      await this.assertSafeExistingPath(root, asset.targetRelativePath);
      if (await this.hashManagedFile(this.resolveTarget(root, asset.targetRelativePath))
        !== asset.observedLocalHash) return false;
    }
    return true;
  }
};
