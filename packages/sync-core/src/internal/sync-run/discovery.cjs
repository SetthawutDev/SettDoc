/*
 * Purpose: Retrieves and verifies hierarchy evidence, revoking stale removal authority before uncertain discovery.
 * Used by:
 *   - packages/sync-core/src/sync-engine.cjs
 */
"use strict";
const {
  path,
  planHierarchyPaths,
  SYNC_MODES,
  isCanceled,
  safeFailure,
  metadataRevision,
  hierarchyPlan,
  mergeIncompleteHierarchy,
} = require('./shared.cjs');
// New or incomplete discovery must revoke earlier removal authority before it can influence the path plan.
async function discoverRun(context) {
  let {
    rootPageId,
    mode,
    signal,
    reportProgress,
    failures,
    runIssues,
    canceled,
    snapshot,
    entriesById,
    project,
    contentById,
    workingHierarchy,
    plan,
    discovery,
    hierarchyOperationCompleted,
    incrementalIds,
    metadataCache,
    contentCache,
    unknownChildrenByParent,
    invalidateRemovalAuthority,
  } = context;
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


  return { canceled, runIssues, workingHierarchy, plan, discovery, hierarchyOperationCompleted };
}
module.exports = { discoverRun };
