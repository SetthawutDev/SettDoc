const { successfulHierarchyAt } = require("./sync-scheduling-policy.cjs");
const path = require("node:path");
const { storageIssueCode } = require("../../shared-contracts/src/sync-issues.cjs");
const { planHierarchyPaths, createProjectHierarchy } = require("./hierarchy-path-planner.cjs");
const { apiFailureEvidence } = require("./api-failure-evidence.cjs");
const { planPageAssets } = require("./asset-planner.cjs");
const { createReferenceResolutionContext, resolveReferenceTargets } = require("./reference-context.cjs");
const { convertPageToCandidate } = require("./markdown-converter.cjs");
const { SyncProjectStorage } = require("../../storage/src/sync-project-storage.cjs");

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

  async runExclusive(request) {
    const { projectId, rootPageId, storageRoot, mode, signal } = request;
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

    if (!canceled && mode === SYNC_MODES.INCREMENTAL) {
      // Read changed known pages once, before planning output. This lets new
      // descendants and parent links share the same final path plan.
      const knownIds = new Set(workingHierarchy.map((page) => page.pageId));
      const absentIds = new Set(snapshot.confirmedAbsentPageIds || []);
      const knownWork = incrementalIds();
      for (const pageId of [...knownWork].sort()) {
        if (signal?.aborted) { canceled = true; break; }
        if (absentIds.has(pageId)) continue;
        const existing = entriesById.get(pageId);
        if (this.storage.notionAuthoritative && existing?.ownershipError) continue;
        let revision;
        try {
          revision = metadataRevision(await this.reader.retrievePage(pageId, signal), pageId);
          metadataCache.set(pageId, { revision });
        } catch (error) {
          metadataCache.set(pageId, { error });
          if (isCanceled(error, signal)) { canceled = true; break; }
          continue;
        }
        if (signal?.aborted) { canceled = true; break; }
        if (existing?.entry.conflict) continue;
        const prior = contentById.get(pageId);
        if (existing?.valid && prior?.revision != null && revision !== null
          && prior.revision === revision) continue;
        try {
          const unknown = new Set();
          const page = await this.reader.readPage(pageId, { signal,
            onChildPage: (childPageId) => {
              if (!knownIds.has(childPageId)) unknown.add(childPageId);
            } });
          if (page?.pageId !== pageId || page.complete === false) {
            throw Object.assign(new Error("Page retrieval is incomplete or has a different identity."), { code: "invalid_response" });
          }
          contentCache.set(pageId, { page });
          if (unknown.size > 0) unknownChildrenByParent.set(pageId, unknown);
        } catch (error) {
          contentCache.set(pageId, { error });
          if (isCanceled(error, signal)) { canceled = true; break; }
        }
      }

      if (!canceled && unknownChildrenByParent.size > 0) {
        reportProgress({ stage: "Discovering pages…" });
        await invalidateRemovalAuthority();
        try {
          discovery = await this.hierarchyDiscovery.discover(rootPageId, { signal });
          canceled = signal?.aborted === true
            || discovery.failures.some((failure) => failure.code === "canceled");
          if (!discovery.complete || discovery.rootPageId !== rootPageId) {
            failures.push(...discovery.failures.map((failure) => ({
              ...safeFailure(failure, `hierarchy_${failure.stage}`, failure.pageId),
            })));
            throw Object.assign(new Error("Child hierarchy discovery is incomplete."), { code: "invalid_response" });
          }
          // Validate the complete result before adopting only positive additions.
          // Retain existing nodes' title/parent metadata; absence grants no removal.
          planHierarchyPaths(discovery);
          const discoveredById = new Map(discovery.nodes.map((node) => [node.pageId, node]));
          for (const [parentId, childIds] of unknownChildrenByParent) {
            for (const childId of childIds) {
              if (discoveredById.get(childId)?.parentPageId !== parentId) {
                throw Object.assign(new Error("Child membership could not be verified."), { code: "invalid_response" });
              }
            }
          }
          const additions = discovery.nodes.filter((node) => !knownIds.has(node.pageId));
          const expanded = [...workingHierarchy, ...additions];
          plan = hierarchyPlan(expanded);
          workingHierarchy = expanded;
          project.authoritativeHierarchy = expanded.map((node) => ({ ...node }));
          hierarchyOperationCompleted = true;
        } catch (error) {
          canceled = canceled || isCanceled(error, signal);
          runIssues += 1;
          failures.push(safeFailure(error, "hierarchy_discovery", rootPageId));
          // Keep triggering parents' revisions retryable, including when the
          // missing child's metadata could not enter the discovered hierarchy.
          for (const pageId of unknownChildrenByParent.keys()) contentCache.set(pageId, { error });
        }
      }
    }

    if (!canceled && mode !== SYNC_MODES.INCREMENTAL) {
      await invalidateRemovalAuthority();
      try {
        discovery = await this.hierarchyDiscovery.discover(rootPageId, { signal });
        const discoveryCanceled = signal?.aborted === true
          || discovery.failures.some((failure) => failure.code === "canceled");
        canceled = discoveryCanceled;
        hierarchyOperationCompleted = !discoveryCanceled;
        if (discovery.complete) {
          workingHierarchy = [...discovery.nodes];
          plan = planHierarchyPaths(discovery);
          project.authoritativeHierarchy = workingHierarchy.map((node) => ({ ...node }));
        } else {
          workingHierarchy = mergeIncompleteHierarchy(workingHierarchy, discovery.nodes);
          plan = hierarchyPlan(workingHierarchy);
          runIssues += 1;
          failures.push(...discovery.failures.map((failure) => Object.freeze({
            ...safeFailure(failure, `hierarchy_${failure.stage}`, failure.pageId),
          })));
        }
      } catch (error) {
        canceled = isCanceled(error, signal);
        runIssues += 1;
        failures.push(safeFailure(error, "hierarchy_discovery", rootPageId));
      }
    }

    const plannedTargets = targetsFromPlan(plan);
    const newTargets = mode === SYNC_MODES.INCREMENTAL || !discovery?.complete
      ? Object.assign(Object.create(null), oldTargets, plannedTargets)
      : plannedTargets;
    // A newly created Notion page may reuse the path of a confirmed-absent
    // page with a different ID. Validate its complete candidate first, but
    // wait until the existing Full cleanup archives the old owner to publish.
    const retiringPathOwners = new Map();
    const continuingPaths = new Set();
    if (this.storage.notionAuthoritative && mode === SYNC_MODES.FULL && discovery?.complete) {
      const presentIds = new Set(discovery.nodes.map((node) => node.pageId));
      for (const item of entries) {
        const ownedPaths = [item.entry.targetRelativePath,
          ...(item.entry.assets || []).map((asset) => asset.targetRelativePath)];
        for (const relative of ownedPaths) {
          const key = managedPathKey(relative);
          if (presentIds.has(item.entry.pageId)) continuingPaths.add(key);
          else retiringPathOwners.set(key, item.entry.pageId);
        }
      }
    }
    const deferredPageIds = [];
    let pageIds;
    if (mode === SYNC_MODES.INCREMENTAL) {
      pageIds = incrementalIds();
      const rediscoveredIds = new Set(hierarchyOperationCompleted && discovery?.complete
        ? discovery.nodes.map((page) => page.pageId) : []);
      for (const pageId of snapshot.confirmedAbsentPageIds || []) {
        if (!rediscoveredIds.has(pageId)) pageIds.delete(pageId);
      }
    } else {
      pageIds = new Set((plan?.pages || []).map((page) => page.pageId));
    }

    reportProgress({ completed: 0, total: pageIds.size, stage: "Synchronizing pages…" });
    const recordPageResult = (result) => {
      pageResults.push(result);
      reportProgress({ completed: pageResults.length, total: pageIds.size, stage: "Synchronizing pages…" });
    };

    for (const pageId of [...pageIds].sort()) {
      if (canceled || signal?.aborted) {
        canceled = true;
        break;
      }
      const existing = entriesById.get(pageId) || null;
      const targetRelativePath = newTargets[pageId] || existing?.entry.targetRelativePath;
      if (!targetRelativePath) {
        summary.failed += 1;
        runIssues += 1;
        recordPageResult({ pageId, status: "failed", classification: "failed" });
        failures.push({ pageId, stage: "path_planning", category: "missing_target" });
        continue;
      }
      summary.examined += 1;
      if (this.storage.notionAuthoritative && existing?.ownershipError) {
        summary.failed += 1;
        failures.push({ pageId, stage: "ownership", category: "ownership_changed" });
        recordPageResult({ pageId, status: "failed", classification: "failed" });
        continue;
      }
      let revision;
      let freshMetadata;
      try {
        const cached = metadataCache.get(pageId);
        if (cached?.error) throw cached.error;
        revision = cached ? cached.revision
          : metadataRevision(freshMetadata = await this.reader.retrievePage(pageId, signal), pageId);
        if (signal?.aborted) {
          canceled = true;
          break;
        }
      } catch (error) {
        if (isCanceled(error, signal)) {
          canceled = true;
          break;
        }
        if (isInaccessible(error)) {
          summary.inaccessible += 1;
          recordPageResult({ pageId, status: "inaccessible", classification: "inaccessible" });
        } else {
          summary.failed += 1;
          recordPageResult({ pageId, status: "failed", classification: "failed" });
        }
        failures.push(safeFailure(error, "page_metadata", pageId));
        continue;
      }

      const priorContent = contentById.get(pageId) || null;
      const pathChanged = existing !== null
        && existing.entry.targetRelativePath !== targetRelativePath;
      const dependencyChanged = priorContent !== null && referencesChanged(
        pageId,
        priorContent.pageReferenceIds,
        oldTargets,
        newTargets,
      );
      const revisionUnchanged = priorContent !== null
        && priorContent.revision !== null
        && revision !== null
        && priorContent.revision === revision;
      if (existing?.entry.conflict) {
        summary.conflicted += 1;
        recordPageResult({
          pageId,
          status: "conflict",
          classification: "conflict",
          resolutionState: existing.entry.conflict.state,
        });
        continue;
      }
      const needsContent = existing === null
        || !existing.valid
        || !revisionUnchanged
        || dependencyChanged;

      if (!needsContent) {
        if (pathChanged) {
          let relocation;
          try {
            relocation = await this.storage.relocatePage({
              storageRoot,
              projectId,
              pageId,
              targetRelativePath,
              ...(this.storage.notionAuthoritative ? { ownershipEvidence: existing.ownershipEvidence } : {}),
            });
          } catch (error) {
            summary.failed += 1;
            failures.push(safeFailure(error, "safe_relocation", pageId));
            recordPageResult({ pageId, status: "failed", classification: "failed" });
            continue;
          }
          if (relocation.status === "conflict") {
            if (this.storage.notionAuthoritative) {
              summary.failed += 1;
              failures.push({ pageId, stage: "safe_relocation", category: "ownership_changed" });
              recordPageResult({ pageId, status: "failed", classification: "failed" });
              continue;
            }
            if (relocation.reason === "unexpected_local_edit") {
              try {
                await this.storage.recordConflict({ storageRoot, projectId, pageId });
              } catch (error) {
                runIssues += 1;
                failures.push(safeFailure(error, "conflict_persistence", pageId));
              }
            }
            summary.conflicted += 1;
            recordPageResult({ pageId, status: "conflict", classification: "conflict" });
            continue;
          }
          summary.relocated += 1;
          recordPageResult({ pageId, status: "relocated", classification: "relocated" });
        } else {
          summary.unchanged += 1;
          recordPageResult({ pageId, status: "unchanged", classification: "unchanged" });
        }
        contentById.set(pageId, {
          pageId,
          revision,
          pageReferenceIds: [...priorContent.pageReferenceIds],
        });
        continue;
      }

      const classification = existing === null ? "new" : pathChanged
        ? "relocated" : "content_update";
      try {
        const cached = contentCache.get(pageId);
        if (cached?.error) throw cached.error;
        const page = cached ? cached.page : await this.reader.readPage(pageId, { signal, metadata: freshMetadata });
        if (page?.pageId !== pageId || page.complete === false) {
          throw Object.assign(new Error("Page retrieval is incomplete or has a different identity."), { code: "invalid_response" });
        }
        const assetPlan = planPageAssets({ page, pageRelativeMarkdownPath: targetRelativePath });
        const referenceContext = createReferenceResolutionContext({
          pageTargets: newTargets,
          assetTargets: assetPlan.assetTargets,
        });
        const candidate = convertPageToCandidate({
          projectId,
          targetRelativePath,
          page,
          referenceContext,
        });
        const assetCandidates = [];
        for (const asset of assetPlan.assets) {
          if (canReuseAsset(existing, asset, targetRelativePath)) continue;
          if (signal?.aborted) {
            const error = new Error("Canceled.");
            error.code = "canceled";
            throw error;
          }
          assetCandidates.push(await this.assetRetriever.retrieve(asset, { signal }));
        }
        if (signal?.aborted) {
          const error = new Error("Canceled.");
          error.code = "canceled";
          throw error;
        }

        if (!existing && retiringPathOwners.size > 0) {
          const candidatePaths = [targetRelativePath,
            ...assetPlan.assets.map((asset) => asset.targetRelativePath)]
            .map(managedPathKey);
          const reusesRetiredPath = candidatePaths.some((key) => retiringPathOwners.has(key));
          // A path owned by a continuing page is never eligible for reuse.
          if (reusesRetiredPath && !candidatePaths.some((key) => continuingPaths.has(key))) {
            deferredPageIds.push(pageId);
            continue;
          }
        }

        if (pathChanged) {
          const relocation = await this.storage.relocatePage({
            storageRoot,
            projectId,
            pageId,
            targetRelativePath,
            ...(this.storage.notionAuthoritative ? { ownershipEvidence: existing?.ownershipEvidence } : {}),
          });
          if (relocation.status === "conflict") {
            if (this.storage.notionAuthoritative) throw Object.assign(new Error("Safe relocation failed."), { code: "ownership_changed" });
            if (relocation.reason === "unexpected_local_edit") {
              try {
                await this.storage.recordConflict({ storageRoot, projectId, pageId });
              } catch (error) {
                runIssues += 1;
                failures.push(safeFailure(error, "conflict_persistence", pageId));
              }
            }
            summary.conflicted += 1;
            recordPageResult({ pageId, status: "conflict", classification: "conflict" });
            continue;
          }
        }
        let ownershipEvidence = existing?.ownershipEvidence;
        if (this.storage.notionAuthoritative && pathChanged) {
          const relocated = await this.storage.load({ storageRoot, projectId, rootPageId });
          ownershipEvidence = relocated.pages.find((p) => p.entry.pageId === pageId)?.ownershipEvidence;
          if (!ownershipEvidence) throw Object.assign(new Error("Relocated ownership is unproven."), { code: "ownership_changed" });
        }
        const commit = await this.storage.commitBundle({
          storageRoot,
          candidate,
          assetPlan,
          assetCandidates,
          ...(this.storage.notionAuthoritative && existing ? { ownershipEvidence } : {}),
        });
        if (commit.status === "conflict") {
          if (this.storage.notionAuthoritative) throw Object.assign(new Error("Safe publication failed."), { code: "ownership_changed" });
          if (commit.reason === "unexpected_local_edit") {
            try {
              await this.storage.recordConflict({ storageRoot, projectId, pageId });
            } catch (error) {
              runIssues += 1;
              failures.push(safeFailure(error, "conflict_persistence", pageId));
            }
          }
          summary.conflicted += 1;
          recordPageResult({ pageId, status: "conflict", classification: "conflict" });
          continue;
        }
        summary.committed += 1;
        recordPageResult({ pageId, status: "committed", classification });
        contentById.set(pageId, {
          pageId,
          revision,
          pageReferenceIds: collectPageReferences(page.blocks),
        });
      } catch (error) {
        if (isCanceled(error, signal)) {
          canceled = true;
          break;
        }
        if (isInaccessible(error)) {
          summary.inaccessible += 1;
          recordPageResult({ pageId, status: "inaccessible", classification: "inaccessible" });
        } else {
          summary.failed += 1;
          recordPageResult({ pageId, status: "failed", classification: "failed" });
        }
        failures.push(safeFailure(error, "page_processing", pageId));
      }
    }

    canceled = canceled || signal?.aborted === true;

    const completedAt = this.clock();
    project.content = [...contentById.values()].sort(comparePageIds);
    let outcome = outcomeFor(summary, runIssues, canceled);
    if (outcome === "success"
      && (mode === SYNC_MODES.INCREMENTAL || mode === SYNC_MODES.FULL)) {
      project.lastSuccessfulSyncAt = completedAt;
    }
    if (outcome === "success"
      && discovery
      && hierarchyOperationCompleted) {
      project.lastHierarchyDiscovery = { completedAt, complete: discovery.complete === true };
    }
    const fullIsAuthoritative = mode === SYNC_MODES.FULL
      && discovery?.complete === true
      && outcome === "success"
      && !canceled;
    if (fullIsAuthoritative) {
      project.lastFullReconciliationAt = completedAt;
      project.fullReconciliationGeneration = (project.fullReconciliationGeneration || 0) + 1;
    }

    const removalCandidates = [];
    if (fullIsAuthoritative) {
      const present = new Set(discovery.nodes.map((node) => node.pageId));
      for (const item of entries.filter((candidate) => !present.has(candidate.entry.pageId))) {
        removalCandidates.push({
          projectId,
          pageId: item.entry.pageId,
          priorManagedPath: item.entry.targetRelativePath,
          priorCommitted: {
            generatedHash: item.entry.generatedHash,
            ownershipId: item.entry.ownershipId,
            validAtRunStart: item.valid,
            assets: (item.entry.assets || []).map((asset) => ({ ...asset })),
          },
          evidence: {
            mode: SYNC_MODES.FULL,
            rootPageId,
            completedAt,
            hierarchyComplete: true,
            generation: project.fullReconciliationGeneration,
          },
        });
      }
    }
    let stateSaved = false;
    try {
      const saved = await this.storage.saveProjectState({ storageRoot, project,
        ...(this.storage.notionAuthoritative && fullIsAuthoritative ? { removalCandidates } : {}) });
      stateSaved = saved.status === "committed";
      if (!stateSaved) throw Object.assign(new Error("State conflict."), { code: saved.reason || "conflict" });
    } catch (error) {
      runIssues += 1;
      failures.push(safeFailure(error, "manifest_reconciliation_state"));
      outcome = outcomeFor(summary, runIssues, canceled);
    }

    if (!stateSaved || outcome !== "success") removalCandidates.length = 0;
    summary.removalCandidates = removalCandidates.length;
    return frozenResult({
      mode,
      outcome,
      summary,
      pages: pageResults,
      removalCandidates,
      failures,
      deferredPageIds: outcome === "success" ? deferredPageIds : [],
    });
  }
}

module.exports = { SYNC_MODES, SyncEngine };
