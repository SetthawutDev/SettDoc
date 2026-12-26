/*
 * Purpose: Validates manifest structure and ownership-related records before publication or inspection.
 * Used by:
 *   - packages/storage/src/internal/single-page-commit/shared.cjs
 */
"use strict";
const { SafeSinglePageCommitError, requireCanonicalPagePath } = require("./primitives.cjs");
const { canonicalPathKey } = require("./bundle-records.cjs");


function withEntry(manifest, nextEntry) {
  return {
    ...manifest,
    version: 1,
    pages: [
      ...manifest.pages.filter((entry) =>
        entry.projectId !== nextEntry.projectId || entry.pageId !== nextEntry.pageId),
      nextEntry,
    ],
  };
}


function findEntry(manifest, projectId, pageId) {
  return manifest.pages.find((entry) => entry.projectId === projectId && entry.pageId === pageId)
    || null;
}


function entriesEqual(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}


function buildBundleAssets(previous, plan, requiredHashes) {
  const requiredPaths = new Set(plan.assets.map((asset) =>
    canonicalPathKey(asset.targetRelativePath)));
  const retained = (previous?.assets || [])
    .filter((asset) => !requiredPaths.has(canonicalPathKey(asset.targetRelativePath)))
    .map((asset) => ({ ...asset, required: false }));
  const required = plan.assets.map((asset) => ({
    referenceId: asset.referenceId,
    sourceBlockId: asset.sourceBlockId,
    targetRelativePath: requireCanonicalPagePath(asset.targetRelativePath),
    contentHash: requiredHashes.get(asset.referenceId),
    required: true,
  }));
  return [...retained, ...required].sort((left, right) => {
    const leftKey = `${left.targetRelativePath}\u0000${left.referenceId}`;
    const rightKey = `${right.targetRelativePath}\u0000${right.referenceId}`;
    return leftKey === rightKey ? 0 : leftKey < rightKey ? -1 : 1;
  });
}


// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function validateBundlePaths(bundle) {
  const pageRelativePath = requireCanonicalPagePath(bundle.page.targetRelativePath);
  if (requireCanonicalPagePath(bundle.plan.pageRelativeMarkdownPath) !== pageRelativePath) {
    throw new SafeSinglePageCommitError("INVALID_ASSET_PLAN",
      "The asset plan does not match the canonical page target.");
  }
  for (const planned of bundle.plan.assets) requireCanonicalPagePath(planned.targetRelativePath);
  return pageRelativePath;
}
module.exports = { withEntry, findEntry, entriesEqual, buildBundleAssets, validateBundlePaths };
