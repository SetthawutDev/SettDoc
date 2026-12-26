/*
 * Purpose: Orchestrates discovery, page processing, and committed coverage under a single project writer.
 * Used by:
 *   - apps/desktop/main/src/sync-runtime.cjs
 *   - packages/sync-core/src/sync-policy.cjs
 *   - packages/sync-core/src/sync-scheduler.cjs
 *   - tests/engine/conflict-resolution.test.cjs
 *   - tests/engine/incremental-child-pages.test.cjs
 *   - tests/engine/incremental-membership.test.cjs
 *   - tests/engine/performance-optimization.test.cjs
 *   - tests/engine/runtime-storage-integration.test.cjs
 *   - tests/engine/safe-managed-removal.test.cjs
 *   - tests/engine/sync-progress.test.cjs
 *   - tests/engine/sync-reconciliation-engine.core.test.cjs
 *   - tests/helpers/automatic-sync-qa.cjs
 *   - tests/helpers/sync-reconciliation-engine-fixture.cjs
 *   - tests/helpers/sync-scheduler-fixture.cjs
 *   - tests/integration/rel02-failure-classification.test.cjs
 *   - tests/integration/rel03-recovery.test.cjs
 */
"use strict";
const {
  successfulHierarchyAt,
  SyncProjectStorage,
  SYNC_MODES,
  MODE_VALUES,
  requireIdentity,
  errorCode,
  isCanceled,
  safeFailure,
  defaultProjectState,
  contentMap,
  hierarchyPlan,
  verifiedMembership,
  targetsFromEntries,
  initialSummary,
  frozenResult,
} = require('./internal/sync-run/shared.cjs');
const { discoverRun } = require('./internal/sync-run/discovery.cjs');
const { processPages } = require('./internal/sync-run/page-processing.cjs');
const { reconcileRun } = require('./internal/sync-run/reconciliation.cjs');
class SyncEngine {

  constructor(options = {}) {
    if (typeof options.reader?.retrievePage !== "function"
      || typeof options.reader?.readPage !== "function") {
      throw new TypeError("A Notion reader with metadata and complete-page operations is required.");
    }
    if (typeof options.assetRetriever?.retrieve !== "function") {
      throw new TypeError("An asset retriever is required.");
    }
    this.reader = options.reader;
    this.hierarchyDiscovery = options.hierarchyDiscovery;
    this.assetRetriever = options.assetRetriever;
    this.storage = options.storage || new SyncProjectStorage(options.storageOptions);
    this.clock = options.clock || (() => new Date().toISOString());
  }


  async run(input) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new TypeError("A sync request is required.");
    }
    const projectId = requireIdentity(input.projectId, "projectId");
    const rootPageId = requireIdentity(input.rootPageId, "rootPageId");
    if (typeof input.storageRoot !== "string" || !input.storageRoot) {
      throw new TypeError("storageRoot is required.");
    }
    if (!MODE_VALUES.has(input.mode)) {
      throw new TypeError("mode must be incremental, refresh_hierarchy, or full.");
    }
    if (input.mode !== SYNC_MODES.INCREMENTAL
      && typeof this.hierarchyDiscovery?.discover !== "function") {
      throw new TypeError("Hierarchy discovery is required for this sync mode.");
    }

    try {
      const synchronize = () => this.runExclusive({
        projectId,
        rootPageId,
        storageRoot: input.storageRoot,
        mode: input.mode,
        signal: input.signal,
        onProgress: input.onProgress,
      });
      return await this.storage.runExclusive(input.storageRoot, () =>
        input.mode === SYNC_MODES.FULL && typeof this.reader.withRunCache === "function"
          ? this.reader.withRunCache(synchronize) : synchronize());
    } catch (error) {
      const summary = initialSummary();
      return frozenResult({
        mode: input.mode,
        outcome: isCanceled(error, input.signal) ? "canceled" : "failed",
        summary,
        pages: [],
        removalCandidates: [],
        failures: [safeFailure(error, "run")],
      });
    }
  }

  // Keep discovery, publication, and coverage reconciliation under the caller-owned project writer lock.
  async runExclusive(request) {
    const {
      projectId, rootPageId, storageRoot, mode,
      signal,
    } = request;
    const summary = initialSummary();
    const pageResults = [];
    const reportProgress = (progress) => {
      try { request.onProgress?.(Object.freeze(progress)); } catch {
        // A progress observer must never interrupt safe synchronization.
      }
    };
    reportProgress({ stage: mode === SYNC_MODES.INCREMENTAL ? "Synchronizing pages…" : "Discovering pages…" });
    const failures = [];
    let runIssues = 0;
    let canceled = signal?.aborted === true;
    const snapshot = await this.storage.load({ storageRoot, projectId, rootPageId });
    if (snapshot.status !== "ready") {
      return frozenResult({
        mode,
        outcome: "failed",
        summary,
        pages: [],
        removalCandidates: [],
        failures: [{
          stage: "storage_state",
          category: errorCode({ code: snapshot.reason || "conflict" }),
        }],
      });
    }

    const entries = snapshot.pages;
    const entriesById = new Map(entries.map((item) => [item.entry.pageId, item]));
    const oldTargets = targetsFromEntries(entries);
    const project = snapshot.project || defaultProjectState(projectId, rootPageId);
    const contentById = contentMap(project);
    let workingHierarchy = [...(project.authoritativeHierarchy || [])];
    let plan = hierarchyPlan(workingHierarchy);
    let discovery = null;
    let hierarchyOperationCompleted = false;
    // Only verified complete, project-bound membership may exclude historical
    // managed entries. Missing/incomplete evidence retains the conservative union.
    const membershipIsVerified = verifiedMembership(project, projectId, rootPageId, this.clock());
    const incrementalIds = () => new Set([
      ...(membershipIsVerified ? [] : entriesById.keys()),
      ...workingHierarchy.map((page) => page.pageId),
    ]);
    const metadataCache = new Map();
    const contentCache = new Map();
    const unknownChildrenByParent = new Map();

    const invalidateRemovalAuthority = async () => {
      if (!this.storage.notionAuthoritative) return;
      // New, possibly incomplete evidence must revoke older deletion authority.
      const marker = { completedAt: this.clock(), complete: false,
        successfulCompletedAt: successfulHierarchyAt(project.lastHierarchyDiscovery) };
      const saved = await this.storage.saveProjectState({ storageRoot,
        project: { ...project, lastHierarchyDiscovery: marker } });
      if (saved.status !== "committed") {
        throw Object.assign(new Error("Discovery authority could not be invalidated."), { code: "RECOVERY_REQUIRED" });
      }
      project.lastHierarchyDiscovery = marker;
    };


    const discovered = await discoverRun.call(this, {
      projectId, rootPageId, storageRoot, mode,
      signal, summary, pageResults, reportProgress,
      failures, runIssues, canceled, snapshot,
      entries, entriesById, oldTargets, project,
      contentById, workingHierarchy, plan, discovery,
      hierarchyOperationCompleted, membershipIsVerified, incrementalIds, metadataCache,
      contentCache, unknownChildrenByParent, invalidateRemovalAuthority,
    });
    ({ canceled, runIssues, workingHierarchy, plan, discovery, hierarchyOperationCompleted } = discovered);
    const processed = await processPages.call(this, {
      projectId, rootPageId, storageRoot, mode,
      signal, summary, pageResults, reportProgress,
      failures, runIssues, canceled, snapshot,
      entries, entriesById, oldTargets, project,
      contentById, workingHierarchy, plan, discovery,
      hierarchyOperationCompleted, membershipIsVerified, incrementalIds, metadataCache,
      contentCache, unknownChildrenByParent, invalidateRemovalAuthority,
    });
    ({ canceled, runIssues } = processed);
    return reconcileRun.call(this, {
      projectId, rootPageId, storageRoot, mode,
      signal, summary, pageResults, reportProgress,
      failures, runIssues, canceled, snapshot,
      entries, entriesById, oldTargets, project,
      contentById, workingHierarchy, plan, discovery,
      hierarchyOperationCompleted, membershipIsVerified, incrementalIds, metadataCache,
      contentCache, unknownChildrenByParent, invalidateRemovalAuthority, deferredPageIds: processed.deferredPageIds,
    });

  }
}


module.exports = { SYNC_MODES, SyncEngine };
