/*
 * Purpose: Coordinates legacy conflict choices against the displayed ownership evidence.
 * Used by:
 *   - apps/desktop/main/src/sync-runtime.cjs
 *   - tests/engine/conflict-resolution.test.cjs
 *   - tests/engine/safe-remaining-storage-mutations.test.cjs
 */
const { planPageAssets } = require("./asset-planner.cjs");
const { planHierarchyPaths, createProjectHierarchy } = require("./hierarchy-path-planner.cjs");
const { createReferenceResolutionContext } = require("./reference-context.cjs");
const { convertPageToCandidate } = require("./markdown-converter.cjs");
const { SyncProjectStorage } = require("../../storage/src/sync-project-storage.cjs");

const CONFLICT_ACTIONS = Object.freeze({
  LATER: "later",
  KEEP_LOCAL: "keep_local",
  REPLACE_LATEST: "replace_latest",
});

const ACTION_VALUES = new Set(Object.values(CONFLICT_ACTIONS));
const SAFE_ERROR_CODES = new Set([
  "ACTIVATION_FAILED",
  "ACTIVE_WRITER",
  "COMMIT_INTERRUPTED",
  "INVALID_ASSET_CANDIDATE",
  "INVALID_ASSET_PLAN",
  "INVALID_CANDIDATE",
  "INVALID_CONFLICT_DECISION",
  "INVALID_MANIFEST",
  "INVALID_RECOVERY_STATE",
  "MANAGED_TARGET_COLLISION",
  "MISSING_ASSET_CANDIDATE",
  "RECOVERY_REQUIRED",
  "RELOCATION_FAILED",
  "STAGED_WRITE_INVALID",
  "STORAGE_UNAVAILABLE",
  "UNMANAGED_TARGET_COLLISION",
  "UNSAFE_PATH",
  "canceled",
  "inaccessible",
  "invalid_response",
  "invalid_source",
  "malformed_response",
  "object_not_found",
  "rate_limited",
  "restricted_resource",
  "retrieval_failed",
  "temporary_failure",
  "upstream_failure",
]);

function requireIdentity(value, name) {
  if (typeof value !== "string" || !value || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new TypeError(`${name} must be a stable non-empty identity.`);
  }
  return value;
}

function safeCategory(error) {
  return SAFE_ERROR_CODES.has(error?.code) ? error.code : "operation_failed";
}

function revision(raw, pageId) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || raw.id !== pageId) return null;
  return typeof raw.last_edited_time === "string" && raw.last_edited_time
    ? raw.last_edited_time
    : null;
}

function frozenResult(input) {
  return Object.freeze({ ...input });
}

function pageTargets(snapshot) {
  const targets = Object.create(null);
  for (const item of snapshot.pages) targets[item.entry.pageId] = item.entry.targetRelativePath;
  const nodes = snapshot.project?.authoritativeHierarchy || [];
  if (nodes.length > 0) {
    const plan = planHierarchyPaths(createProjectHierarchy({ pages: nodes }));
    for (const page of plan.pages) targets[page.pageId] = page.relativeMarkdownPath;
  }
  return targets;
}

class ConflictResolver {
  constructor(options = {}) {
    if (typeof options.reader?.retrievePage !== "function"
      || typeof options.reader?.readPage !== "function") {
      throw new TypeError("A read-only Notion reader is required.");
    }
    if (typeof options.assetRetriever?.retrieve !== "function") {
      throw new TypeError("An asset retriever is required.");
    }
    this.reader = options.reader;
    this.assetRetriever = options.assetRetriever;
    this.storage = options.storage || new SyncProjectStorage(options.storageOptions);
  }

  async resolve(input) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new TypeError("A conflict resolution request is required.");
    }
    const action = input.action;
    if (!ACTION_VALUES.has(action)) throw new TypeError("A supported conflict action is required.");
    const projectId = requireIdentity(input.projectId, "projectId");
    const rootPageId = requireIdentity(input.rootPageId, "rootPageId");
    const pageId = requireIdentity(input.pageId, "pageId");
    if (typeof input.storageRoot !== "string" || !input.storageRoot) {
      throw new TypeError("storageRoot is required.");
    }
    const decision = { projectId, pageId, conflict: input.conflict };

    try {
      if (action === CONFLICT_ACTIONS.LATER) {
        return frozenResult(await this.storage.deferConflict({
          storageRoot: input.storageRoot,
          decision,
        }));
      }
      if (action === CONFLICT_ACTIONS.KEEP_LOCAL) {
        return frozenResult(await this.storage.keepLocal({
          storageRoot: input.storageRoot,
          decision,
        }));
      }

      const snapshot = await this.storage.load({
        storageRoot: input.storageRoot,
        projectId,
        rootPageId,
      });
      if (snapshot.status !== "ready") {
        return frozenResult({ status: "failed", category: snapshot.reason || "storage_state" });
      }
      const existing = snapshot.pages.find((item) => item.entry.pageId === pageId);
      if (!existing || JSON.stringify(existing.entry.conflict) !== JSON.stringify(input.conflict)) {
        return frozenResult({ status: "stale_conflict", projectId, pageId });
      }

      const beforeRevision = revision(await this.reader.retrievePage(pageId, input.signal), pageId);
      if (beforeRevision === null) {
        return frozenResult({ status: "failed", category: "remote_freshness_unproven" });
      }
      const page = await this.reader.readPage(pageId, { signal: input.signal });
      if (page?.pageId !== pageId) {
        return frozenResult({ status: "failed", category: "malformed_response" });
      }
      const afterRevision = revision(await this.reader.retrievePage(pageId, input.signal), pageId);
      if (afterRevision === null || afterRevision !== beforeRevision) {
        return frozenResult({ status: "failed", category: "remote_changed_during_resolution" });
      }

      const targetRelativePath = existing.entry.targetRelativePath;
      const assetPlan = planPageAssets({ page, pageRelativeMarkdownPath: targetRelativePath });
      const targets = pageTargets(snapshot);
      const candidate = convertPageToCandidate({
        projectId,
        targetRelativePath,
        page,
        referenceContext: createReferenceResolutionContext({
          pageTargets: targets,
          assetTargets: assetPlan.assetTargets,
        }),
      });
      const assetCandidates = [];
      for (const asset of assetPlan.assets) {
        assetCandidates.push(await this.assetRetriever.retrieve(asset, { signal: input.signal }));
      }
      const commitRevision = revision(await this.reader.retrievePage(pageId, input.signal), pageId);
      if (commitRevision === null || commitRevision !== beforeRevision) {
        return frozenResult({ status: "failed", category: "remote_changed_during_resolution" });
      }
      const replaced = await this.storage.replaceConflictBundle({
        storageRoot: input.storageRoot,
        decision,
        candidate,
        assetPlan,
        assetCandidates,
      });
      if (replaced.status === "committed" || replaced.status === "unchanged") {
        return frozenResult({ status: "replaced", projectId, pageId });
      }
      return frozenResult(replaced);
    } catch (error) {
      return frozenResult({ status: "failed", category: safeCategory(error) });
    }
  }
}

module.exports = { CONFLICT_ACTIONS, ConflictResolver };
