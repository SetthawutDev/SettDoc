/*
 * Purpose: Snapshots page, bundle, conflict, and removal candidates so later mutation cannot change the proposed authority.
 * Used by:
 *   - packages/storage/src/internal/page-commit/shared.cjs
 */
"use strict";
const {
  assetPathKey,
  validateAssetPlan,
  createAssetCandidate,
  HASH_PATTERN,
  CONFLICT_STATES,
  MANIFEST_ASSET_KEYS,
  CONFLICT_ASSET_KEYS,
  SafePageCommitError,
  normalizeRelativePath,
  snapshotCandidate,
} = require("./primitives.cjs");
const { validateManifest, validateObservedHash, manifestAssets } = require("./manifest-schema.cjs");


function requireRemovalIdentity(value, name) {
  if (typeof value !== "string" || !value || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new SafePageCommitError("INVALID_REMOVAL_CANDIDATE", `${name} is invalid.`);
  }
  return value;
}


function normalizeRemovalAssets(input) {
  if (!Array.isArray(input)) {
    throw new SafePageCommitError("INVALID_REMOVAL_CANDIDATE", "Removal asset ownership is required.");
  }
  const assets = input.map((asset) => {
    if (!asset || typeof asset !== "object" || Array.isArray(asset)
      || Object.keys(asset).some((key) => !MANIFEST_ASSET_KEYS.has(key))
      || Object.keys(asset).length !== MANIFEST_ASSET_KEYS.size
      || !HASH_PATTERN.test(asset.contentHash || "")
      || typeof asset.required !== "boolean") {
      throw new SafePageCommitError("INVALID_REMOVAL_CANDIDATE", "Removal asset ownership is invalid.");
    }
    return {
      referenceId: requireRemovalIdentity(asset.referenceId, "asset.referenceId"),
      sourceBlockId: requireRemovalIdentity(asset.sourceBlockId, "asset.sourceBlockId"),
      targetRelativePath: normalizeRelativePath(asset.targetRelativePath),
      contentHash: asset.contentHash,
      required: asset.required,
    };
  });
  return assets.sort((left, right) => {
    const leftKey = `${left.targetRelativePath}\u0000${left.referenceId}`;
    const rightKey = `${right.targetRelativePath}\u0000${right.referenceId}`;
    return leftKey === rightKey ? 0 : leftKey < rightKey ? -1 : 1;
  });
}


// Copy cleanup authority before later mutations so callers cannot silently change which managed
// object may be retired.
function snapshotRemovalCandidate(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)
    || Object.keys(input).some((key) => ![
      "projectId", "pageId", "priorManagedPath", "priorCommitted", "evidence",
    ].includes(key))) {
    throw new SafePageCommitError("INVALID_REMOVAL_CANDIDATE", "Removal evidence is invalid.");
  }
  const projectId = requireRemovalIdentity(input.projectId, "projectId");
  const pageId = requireRemovalIdentity(input.pageId, "pageId");
  const priorManagedPath = normalizeRelativePath(input.priorManagedPath);
  const prior = input.priorCommitted;
  if (!prior || typeof prior !== "object" || Array.isArray(prior)
    || Object.keys(prior).some((key) => ![
      "generatedHash", "ownershipId", "validAtRunStart", "assets",
    ].includes(key))
    || !HASH_PATTERN.test(prior.generatedHash || "")
    || typeof prior.validAtRunStart !== "boolean") {
    throw new SafePageCommitError("INVALID_REMOVAL_CANDIDATE", "Prior committed ownership is invalid.");
  }
  const ownershipId = requireRemovalIdentity(prior.ownershipId, "priorCommitted.ownershipId");
  const assets = normalizeRemovalAssets(prior.assets);
  try {
    validateManifest({
      version: 1,
      pages: [{
        projectId,
        pageId,
        ownershipId,
        targetRelativePath: priorManagedPath,
        generatedHash: prior.generatedHash,
        ...(assets.length > 0 ? { assets } : {}),
      }],
    });
  } catch (error) {
    throw new SafePageCommitError(
      "INVALID_REMOVAL_CANDIDATE",
      "Prior committed ownership is invalid.",
      { cause: error },
    );
  }
  const evidence = input.evidence;
  if (!evidence || typeof evidence !== "object" || Array.isArray(evidence)
    || Object.keys(evidence).some((key) => ![
      "mode", "rootPageId", "completedAt", "hierarchyComplete", "generation",
    ].includes(key))
    || evidence.mode !== "full"
    || evidence.hierarchyComplete !== true
    || typeof evidence.completedAt !== "string" || !evidence.completedAt
    || !Number.isInteger(evidence.generation) || evidence.generation <= 0) {
    throw new SafePageCommitError("INVALID_REMOVAL_CANDIDATE", "Full reconciliation evidence is invalid.");
  }
  const rootPageId = requireRemovalIdentity(evidence.rootPageId, "evidence.rootPageId");
  return Object.freeze({
    projectId,
    pageId,
    priorManagedPath,
    priorCommitted: Object.freeze({
      generatedHash: prior.generatedHash,
      ownershipId,
      validAtRunStart: prior.validAtRunStart,
      assets: Object.freeze(assets.map((asset) => Object.freeze(asset))),
    }),
    evidence: Object.freeze({
      mode: "full",
      rootPageId,
      completedAt: evidence.completedAt,
      hierarchyComplete: true,
      generation: evidence.generation,
    }),
  });
}


// Return a validated immutable snapshot so consumers cannot change the evidence between planning
// and execution.
function snapshotBundle(candidate, assetPlan, assetCandidates) {
  const page = snapshotCandidate(candidate);
  let plan;
  try {
    plan = validateAssetPlan(assetPlan);
  } catch (error) {
    throw new SafePageCommitError("INVALID_ASSET_PLAN", "The asset plan is invalid.", { cause: error });
  }
  if (plan.pageId !== page.pageId
    || normalizeRelativePath(plan.pageRelativeMarkdownPath) !== page.targetRelativePath) {
    throw new SafePageCommitError("INVALID_ASSET_PLAN", "The asset plan does not match the page candidate.");
  }
  if (!Array.isArray(assetCandidates)) {
    throw new SafePageCommitError("INVALID_ASSET_CANDIDATE", "Asset candidates must be an array.");
  }
  const plannedByReference = new Map(plan.assets.map((asset) => [asset.referenceId, asset]));
  const candidatesByReference = new Map();
  for (const input of assetCandidates) {
    let asset;
    try {
      asset = createAssetCandidate(input);
    } catch (error) {
      throw new SafePageCommitError(
        "INVALID_ASSET_CANDIDATE",
        "An asset candidate is invalid.",
        { cause: error },
      );
    }
    const planned = plannedByReference.get(asset.referenceId);
    if (!planned
      || planned.sourceBlockId !== asset.sourceBlockId
      || normalizeRelativePath(planned.targetRelativePath) !== normalizeRelativePath(asset.targetRelativePath)) {
      throw new SafePageCommitError(
        "INVALID_ASSET_CANDIDATE",
        "An asset candidate does not match the asset plan.",
      );
    }
    if (candidatesByReference.has(asset.referenceId)) {
      throw new SafePageCommitError("INVALID_ASSET_CANDIDATE", "Asset candidates contain a duplicate identity.");
    }
    candidatesByReference.set(asset.referenceId, asset);
  }
  return Object.freeze({ page, plan, candidatesByReference });
}


// Return a validated immutable snapshot so consumers cannot change the evidence between planning
// and execution.
function snapshotConflictDecision(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)
    || Object.keys(input).some((key) => !["projectId", "pageId", "conflict"].includes(key))
    || typeof input.projectId !== "string" || !input.projectId
    || typeof input.pageId !== "string" || !input.pageId
    || !input.conflict || typeof input.conflict !== "object" || Array.isArray(input.conflict)) {
    throw new SafePageCommitError("INVALID_CONFLICT_DECISION", "Conflict identity is invalid.");
  }
  const conflict = input.conflict;
  const allowedKeys = new Set([
    "state",
    "ownershipId",
    "generatedHash",
    "observedLocalHash",
    "observedAssets",
  ]);
  if (Object.keys(conflict).some((key) => !allowedKeys.has(key))
    || Object.keys(conflict).length !== allowedKeys.size
    || !CONFLICT_STATES.has(conflict.state)
    || typeof conflict.ownershipId !== "string" || !conflict.ownershipId
    || !HASH_PATTERN.test(conflict.generatedHash || "")
    || !Array.isArray(conflict.observedAssets)) {
    throw new SafePageCommitError("INVALID_CONFLICT_DECISION", "Conflict identity is invalid.");
  }
  validateObservedHash(conflict.observedLocalHash, "conflict.observedLocalHash");
  const observedAssets = conflict.observedAssets.map((asset) => {
    if (!asset || typeof asset !== "object" || Array.isArray(asset)
      || Object.keys(asset).some((key) => !CONFLICT_ASSET_KEYS.has(key))
      || Object.keys(asset).length !== CONFLICT_ASSET_KEYS.size
      || typeof asset.referenceId !== "string" || !asset.referenceId
      || typeof asset.targetRelativePath !== "string" || !asset.targetRelativePath) {
      throw new SafePageCommitError("INVALID_CONFLICT_DECISION", "Conflict asset identity is invalid.");
    }
    validateObservedHash(asset.observedLocalHash, "conflict asset observedLocalHash");
    return Object.freeze({
      referenceId: asset.referenceId,
      targetRelativePath: normalizeRelativePath(asset.targetRelativePath),
      observedLocalHash: asset.observedLocalHash,
    });
  });
  return Object.freeze({
    projectId: input.projectId,
    pageId: input.pageId,
    conflict: Object.freeze({
      state: conflict.state,
      ownershipId: conflict.ownershipId,
      generatedHash: conflict.generatedHash,
      observedLocalHash: conflict.observedLocalHash,
      observedAssets: Object.freeze(observedAssets),
    }),
  });
}





function buildNextAssets(previous, plan, requiredHashes) {
  const requiredPaths = new Set(plan.assets.map((asset) => assetPathKey(asset.targetRelativePath)));
  const retained = manifestAssets(previous)
    .filter((asset) => !requiredPaths.has(assetPathKey(asset.targetRelativePath)))
    .map((asset) => ({ ...asset, required: false }));
  const required = plan.assets.map((asset) => ({
    referenceId: asset.referenceId,
    sourceBlockId: asset.sourceBlockId,
    targetRelativePath: normalizeRelativePath(asset.targetRelativePath),
    contentHash: requiredHashes.get(asset.referenceId),
    required: true,
  }));
  return [...retained, ...required].sort((left, right) => {
    const leftKey = `${left.targetRelativePath}\u0000${left.referenceId}`;
    const rightKey = `${right.targetRelativePath}\u0000${right.referenceId}`;
    return leftKey === rightKey ? 0 : leftKey < rightKey ? -1 : 1;
  });
}
module.exports = {
  requireRemovalIdentity,
  normalizeRemovalAssets,
  snapshotRemovalCandidate,
  snapshotBundle,
  snapshotConflictDecision,
  buildNextAssets,
};
