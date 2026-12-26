/*
 * Purpose: Persists completed coverage and grants removal authority only after authoritative successful Full reconciliation.
 * Used by:
 *   - packages/sync-core/src/sync-engine.cjs
 */
"use strict";
const { SYNC_MODES, comparePageIds, safeFailure, outcomeFor, frozenResult } = require('./shared.cjs');
// Successful retrieval alone is insufficient deletion authority: committed coverage must confirm a
// complete, uncanceled Full run.
async function reconcileRun(context) {
  let {
    projectId,
    rootPageId,
    storageRoot,
    mode,
    summary,
    pageResults,
    failures,
    runIssues,
    canceled,
    entries,
    project,
    contentById,
    discovery,
    hierarchyOperationCompleted,
    deferredPageIds,
  } = context;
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
module.exports = { reconcileRun };
