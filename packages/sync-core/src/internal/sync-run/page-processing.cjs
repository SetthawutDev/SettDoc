/*
 * Purpose: Processes pages against the final path plan, validates candidates, and defers unsafe path reuse.
 * Used by:
 *   - packages/sync-core/src/sync-engine.cjs
 */
"use strict";
const {
  path,
  planPageAssets,
  createReferenceResolutionContext,
  convertPageToCandidate,
  SYNC_MODES,
  isCanceled,
  isInaccessible,
  safeFailure,
  metadataRevision,
  collectPageReferences,
  canReuseAsset,
  managedPathKey,
  targetsFromPlan,
  referencesChanged,
} = require('./shared.cjs');
// Candidate validation must finish before publication or path reuse; one page failure must retain
// the last valid output.
async function processPages(context) {
  let {
    projectId,
    rootPageId,
    storageRoot,
    mode,
    signal,
    summary,
    pageResults,
    reportProgress,
    failures,
    runIssues,
    canceled,
    snapshot,
    entries,
    entriesById,
    oldTargets,
    contentById,
    plan,
    discovery,
    hierarchyOperationCompleted,
    incrementalIds,
    metadataCache,
    contentCache,
  } = context;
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


  return { canceled, runIssues, deferredPageIds };
}
module.exports = { processPages };
