/*
 * Purpose: Collects private schema dependencies for facade and behavior modules without holding per-project state.
 * Used by:
 *   - packages/sync-core/src/internal/sync-run/discovery.cjs
 *   - packages/sync-core/src/internal/sync-run/page-processing.cjs
 *   - packages/sync-core/src/internal/sync-run/reconciliation.cjs
 *   - packages/sync-core/src/sync-engine.cjs
 */
"use strict";
const { successfulHierarchyAt } = require("../../sync-scheduling-policy.cjs");
const path = require("node:path");
const { storageIssueCode } = require("../../../../shared-contracts/src/sync-issues.cjs");
const { planHierarchyPaths, createProjectHierarchy } = require("../../hierarchy-path-planner.cjs");
const { apiFailureEvidence } = require("../../api-failure-evidence.cjs");
const { planPageAssets } = require("../../asset-planner.cjs");
const {
  createReferenceResolutionContext,
  resolveReferenceTargets,
} = require("../../reference-context.cjs");
const { convertPageToCandidate } = require("../../markdown-converter.cjs");
const { SyncProjectStorage } = require("../../../../storage/src/sync-project-storage.cjs");

const SYNC_MODES = Object.freeze({
  INCREMENTAL: "incremental",
  REFRESH_HIERARCHY: "refresh_hierarchy",
  FULL: "full",
});
const MODE_VALUES = new Set(Object.values(SYNC_MODES));
const SAFE_FAILURE_CODES = new Set([
  "authentication_required", "network_failure", "asset_unavailable",
  "ACTIVATION_FAILED",
  "ACTIVE_WRITER",
  "COMMIT_INTERRUPTED",
  "INVALID_ASSET_CANDIDATE",
  "INVALID_ASSET_PLAN",
  "INVALID_CANDIDATE",
  "INVALID_CONFLICT_DECISION",
  "INVALID_MANIFEST",
  "INVALID_RECOVERY_STATE",
  "LOCAL_CONFLICT",
  "MANAGED_TARGET_COLLISION",
  "MISSING_ASSET_CANDIDATE",
  "PAGE_NOT_COMMITTED",
  "RECOVERY_REQUIRED",
  "RELOCATION_FAILED",
  "STAGED_WRITE_INVALID",
  "STORAGE_UNAVAILABLE",
  "UNMANAGED_TARGET_COLLISION",
  "UNSAFE_PATH",
  "canceled",
  "conflict",
  "ambiguous_recovery_state",
  "inaccessible",
  "invalid_response",
  "invalid_source",
  "malformed_response",
  "object_not_found",
  "project_root_mismatch",
  "rate_limited",
  "restricted_resource",
  "retrieval_failed",
  "temporary_failure",
  "unexpected_local_edit",
  "migration_required",
  "ownership_changed",
  "unmanaged_target_collision",
  "managed_target_collision",
  "upstream_failure",
]);

function requireIdentity(value, name) {
  if (typeof value !== "string" || !value || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new TypeError(`${name} must be a stable non-empty identity.`);
  }
  return value;
}

function comparePageIds(left, right) {
  if (left.pageId === right.pageId) return 0;
  return left.pageId < right.pageId ? -1 : 1;
}

function errorCode(error) {
  return SAFE_FAILURE_CODES.has(error?.code) ? error.code : "operation_failed";
}

function isCanceled(error, signal) {
  return signal?.aborted === true || errorCode(error) === "canceled" || error?.name === "AbortError";
}

function isInaccessible(error) {
  return ["inaccessible", "object_not_found", "restricted_resource"].includes(errorCode(error));
}

function safeFailure(error, stage, pageId) {
  const recoveryCode = storageIssueCode(error) ?? (error?.name === "AssetRetrievalError"
    && !["authentication_required", "network_failure", "rate_limited", "inaccessible"].includes(error.code) ? "asset_unavailable" : null);
  return Object.freeze({
    ...(pageId ? { pageId } : {}),
    stage,
    category: isInaccessible(error) ? "inaccessible" : errorCode(error),
    ...apiFailureEvidence(error),
    ...(recoveryCode ? { recoveryCode } : {}),
  });
}

function metadataRevision(rawPage, pageId) {
  if (!rawPage || typeof rawPage !== "object" || Array.isArray(rawPage)
    || rawPage.id !== pageId) {
    const error = new Error("Page metadata identity is invalid.");
    error.code = "malformed_response";
    throw error;
  }
  const revision = rawPage.last_edited_time;
  return typeof revision === "string" && revision.length > 0 ? revision : null;
}

function collectPageReferences(blocks, output = new Set()) {
  for (const block of blocks) {
    if (block.type === "page_reference") output.add(block.targetPageId);
    collectPageReferences(block.children || [], output);
  }
  return [...output].sort();
}

function canReuseAsset(existing, planned, targetRelativePath) {
  if (!existing?.valid) return false;
  const previous = (existing.entry.assets || []).find((asset) =>
    asset.required
      && asset.referenceId === planned.referenceId
      && asset.sourceBlockId === planned.sourceBlockId);
  if (!previous) return false;
  const oldDirectory = path.posix.dirname(existing.entry.targetRelativePath);
  const newDirectory = path.posix.dirname(targetRelativePath);
  const expectedTarget = oldDirectory === newDirectory
    ? previous.targetRelativePath
    : path.posix.join(newDirectory, "assets", path.posix.basename(previous.targetRelativePath));
  return expectedTarget === planned.targetRelativePath;
}

function defaultProjectState(projectId, rootPageId) {
  return {
    projectId,
    rootPageId,
    authoritativeHierarchy: [],
    content: [],
    lastSuccessfulSyncAt: null,
    lastHierarchyDiscovery: null,
    lastFullReconciliationAt: null,
    fullReconciliationGeneration: 0,
  };
}

function contentMap(project) {
  return new Map((project.content || []).map((page) => [page.pageId, { ...page }]));
}

function hierarchyPlan(nodes) {
  if (!Array.isArray(nodes) || nodes.length === 0) return null;
  return planHierarchyPaths(createProjectHierarchy({ pages: nodes }));
}

function verifiedMembership(project, projectId, rootPageId, now) {
  const evidence = project.lastHierarchyDiscovery;
  if (project.projectId !== projectId || project.rootPageId !== rootPageId
    || evidence?.complete !== true || typeof evidence.completedAt !== "string") return false;
  const timestamp = Date.parse(evidence.completedAt);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString() !== evidence.completedAt
    || timestamp > Date.parse(now)) return false;
  try {
    return createProjectHierarchy({ pages: project.authoritativeHierarchy }).rootPageId === rootPageId;
  } catch { return false; }
}

function mergeIncompleteHierarchy(previous, positives) {
  const accepted = new Map(previous.map((page) => [page.pageId, { ...page }]));
  let pending = [...positives].sort(comparePageIds);
  let changed = true;
  while (pending.length > 0 && changed) {
    changed = false;
    const deferred = [];
    for (const node of pending) {
      const before = accepted.get(node.pageId);
      accepted.set(node.pageId, { ...node });
      try {
        createProjectHierarchy({ pages: [...accepted.values()] });
        changed = true;
      } catch {
        if (before) accepted.set(node.pageId, before);
        else accepted.delete(node.pageId);
        deferred.push(node);
      }
    }
    pending = deferred;
  }
  return [...accepted.values()].sort(comparePageIds);
}

function targetsFromEntries(entries) {
  const targets = Object.create(null);
  for (const item of entries) targets[item.entry.pageId] = item.entry.targetRelativePath;
  return targets;
}

function managedPathKey(value) {
  return value.normalize("NFC").toLocaleLowerCase("en-US");
}

function targetsFromPlan(plan) {
  const targets = Object.create(null);
  if (!plan) return targets;
  for (const page of plan.pages) targets[page.pageId] = page.relativeMarkdownPath;
  return targets;
}

function referencesChanged(pageId, references, oldTargets, newTargets) {
  if (references.length === 0) return false;
  const oldPagePath = oldTargets[pageId];
  const newPagePath = newTargets[pageId];
  if (!oldPagePath || !newPagePath) return true;
  const oldResolved = resolveReferenceTargets(
    createReferenceResolutionContext({ pageTargets: oldTargets }),
    oldPagePath,
  ).pageTargets;
  const newResolved = resolveReferenceTargets(
    createReferenceResolutionContext({ pageTargets: newTargets }),
    newPagePath,
  ).pageTargets;
  return references.some((referenceId) => oldResolved[referenceId] !== newResolved[referenceId]);
}

function initialSummary() {
  return {
    examined: 0,
    unchanged: 0,
    committed: 0,
    relocated: 0,
    conflicted: 0,
    failed: 0,
    inaccessible: 0,
    removalCandidates: 0,
  };
}

function outcomeFor(summary, runIssues, canceled) {
  if (canceled) return "canceled";
  const negative = runIssues > 0
    || summary.conflicted > 0
    || summary.failed > 0
    || summary.inaccessible > 0;
  if (!negative) return "success";
  const positive = summary.unchanged + summary.committed + summary.relocated;
  return positive > 0 ? "partial_success" : "failed";
}

// Observers receive immutable outcome evidence so presentation code cannot alter the engine result
// after completion.
function frozenResult(input) {
  return Object.freeze({
    mode: input.mode,
    outcome: input.outcome,
    summary: Object.freeze({ ...input.summary }),
    pages: Object.freeze(input.pages.map((page) => Object.freeze({ ...page }))),
    removalCandidates: Object.freeze(
      input.removalCandidates.map((candidate) => Object.freeze({
        ...candidate,
        priorCommitted: Object.freeze({
          ...candidate.priorCommitted,
          assets: Object.freeze(
            candidate.priorCommitted.assets.map((asset) => Object.freeze({ ...asset })),
          ),
        }),
        evidence: Object.freeze({ ...candidate.evidence }),
      })),
    ),
    failures: Object.freeze(input.failures.map((failure) => Object.freeze({ ...failure }))),
    deferredPageIds: Object.freeze([...(input.deferredPageIds || [])]),
  });
}
module.exports = {
  successfulHierarchyAt,
  path,
  storageIssueCode,
  planHierarchyPaths,
  createProjectHierarchy,
  apiFailureEvidence,
  planPageAssets,
  createReferenceResolutionContext,
  resolveReferenceTargets,
  convertPageToCandidate,
  SyncProjectStorage,
  SYNC_MODES,
  MODE_VALUES,
  SAFE_FAILURE_CODES,
  requireIdentity,
  comparePageIds,
  errorCode,
  isCanceled,
  isInaccessible,
  safeFailure,
  metadataRevision,
  collectPageReferences,
  canReuseAsset,
  defaultProjectState,
  contentMap,
  hierarchyPlan,
  verifiedMembership,
  mergeIncompleteHierarchy,
  targetsFromEntries,
  managedPathKey,
  targetsFromPlan,
  referencesChanged,
  initialSummary,
  outcomeFor,
  frozenResult,
};
