/*
 * Purpose: Loads validated committed state and checks whether managed entries still describe active output.
 * Used by:
 *   - packages/storage/src/safe-page-commit.cjs
 */
"use strict";
const { MANIFEST_FILE, emptyManifest, validateManifest, manifestAssets } = require("./shared.cjs");

module.exports = {
async loadManifest(root) {
    const value = await this.readJson(this.statePath(root, MANIFEST_FILE), emptyManifest());
    return validateManifest(value);
  },

async saveManifest(root, manifest) {
    validateManifest(manifest);
    await this.atomicJsonWrite(this.statePath(root, MANIFEST_FILE), manifest);
  },

entriesEqual(left, right) {
    if (left === null || right === null) return left === right;
    return JSON.stringify(left) === JSON.stringify(right);
  },

async entryIsActive(root, entry) {
    if (!entry) return false;
    await this.assertSafeExistingPath(root, entry.targetRelativePath);
    if (await this.hashManagedFile(this.resolveTarget(root, entry.targetRelativePath))
      !== entry.generatedHash) return false;
    for (const asset of manifestAssets(entry).filter((item) => item.required)) {
      await this.assertSafeExistingPath(root, asset.targetRelativePath);
      if (await this.hashManagedFile(this.resolveTarget(root, asset.targetRelativePath))
        !== asset.contentHash) return false;
    }
    return true;
  }
};
