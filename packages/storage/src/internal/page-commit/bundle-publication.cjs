/*
 * Purpose: Stages and publishes page/attachment bundles while preserving checked ownership and collision rules.
 * Used by:
 *   - packages/storage/src/safe-page-commit.cjs
 */
"use strict";
const {
  fs,
  path,
  INTENT_FILE,
  SafePageCommitError,
  normalizeRelativePath,
  validateManifest,
  manifestAssets,
  findEntry,
  conflictIdentityMatches,
  withEntry,
  assetPathKey,
  buildNextAssets,
} = require("./shared.cjs");

module.exports = {
async commitBundleLocked(root, bundle, options = {}) {
    const { page, plan, candidatesByReference } = bundle;
    const manifest = await this.loadManifest(root);
    const previous = findEntry(manifest, page.projectId, page.pageId);
    if (previous && previous.targetRelativePath !== page.targetRelativePath) {
      throw new SafePageCommitError("PATH_CHANGE_UNSUPPORTED", "Page relocation is outside this capability.");
    }
    const conflictDecision = options.conflictDecision || null;
    let observedAssetsByPath = null;
    if (conflictDecision) {
      if (!previous
        || previous.ownershipId !== conflictDecision.conflict.ownershipId
        || previous.generatedHash !== conflictDecision.conflict.generatedHash
        || !conflictIdentityMatches(previous.conflict, conflictDecision.conflict)) {
        return { status: "stale_conflict", projectId: page.projectId, pageId: page.pageId };
      }
      if (!await this.conflictFilesStillMatch(root, previous, previous.conflict)) {
        return { status: "conflict_changed", projectId: page.projectId, pageId: page.pageId };
      }
      observedAssetsByPath = new Map(previous.conflict.observedAssets.map((asset) => [
        assetPathKey(asset.targetRelativePath),
        asset.observedLocalHash,
      ]));
    }

    const targetKeys = new Set([assetPathKey(page.targetRelativePath)]);
    for (const asset of plan.assets) {
      const key = assetPathKey(asset.targetRelativePath);
      if (targetKeys.has(key)) {
        throw new SafePageCommitError("INVALID_ASSET_PLAN", "The bundle contains colliding managed paths.");
      }
      targetKeys.add(key);
    }
    const otherManagedPaths = new Set();
    for (const entry of manifest.pages) {
      if (entry.projectId === page.projectId && entry.pageId === page.pageId) continue;
      otherManagedPaths.add(assetPathKey(entry.targetRelativePath));
      for (const asset of manifestAssets(entry)) {
        otherManagedPaths.add(assetPathKey(asset.targetRelativePath));
      }
    }
    if ([...targetKeys].some((key) => otherManagedPaths.has(key))) {
      throw new SafePageCommitError(
        "MANAGED_TARGET_COLLISION",
        "The page bundle collides with output owned by another page.",
      );
    }

    await this.assertSafeExistingPath(root, page.targetRelativePath);
    const pageTargetPath = this.resolveTarget(root, page.targetRelativePath);
    const currentPageHash = await this.hashManagedFile(pageTargetPath);
    const previousPageHash = conflictDecision
      ? previous.conflict.observedLocalHash
      : previous?.generatedHash || null;
    if (currentPageHash !== previousPageHash) {
      return {
        status: conflictDecision ? "conflict_changed" : "conflict",
        reason: "unexpected_local_edit",
        fileKind: "page",
        expectedGeneratedHash: previousPageHash,
        currentHash: currentPageHash,
      };
    }

    const previousAssets = manifestAssets(previous);
    const requiredHashes = new Map();
    const expectedActiveHashes = new Map([[assetPathKey(page.targetRelativePath), currentPageHash]]);
    const expectedActivePaths = new Map([[assetPathKey(page.targetRelativePath), page.targetRelativePath]]);
    if (conflictDecision) {
      for (const asset of previousAssets) {
        expectedActiveHashes.set(
          assetPathKey(asset.targetRelativePath),
          observedAssetsByPath.get(assetPathKey(asset.targetRelativePath)),
        );
        expectedActivePaths.set(assetPathKey(asset.targetRelativePath), asset.targetRelativePath);
      }
    }
    const plannedStates = [];
    for (const planned of plan.assets) {
      await this.assertSafeExistingPath(root, planned.targetRelativePath);
      const targetPath = this.resolveTarget(root, planned.targetRelativePath);
      const currentHash = await this.hashManagedFile(targetPath);
      const prior = previousAssets.find((asset) =>
        assetPathKey(asset.targetRelativePath) === assetPathKey(planned.targetRelativePath)) || null;
      const expectedCurrentHash = conflictDecision && prior
        ? observedAssetsByPath.get(assetPathKey(planned.targetRelativePath))
        : prior?.contentHash || null;
      if (currentHash !== expectedCurrentHash) {
        return {
          status: conflictDecision ? "conflict_changed" : "conflict",
          reason: prior ? "unexpected_local_edit" : "unmanaged_target_collision",
          fileKind: "asset",
          assetReferenceId: planned.referenceId,
          expectedContentHash: prior?.contentHash || null,
          currentHash,
        };
      }

      const candidate = candidatesByReference.get(planned.referenceId) || null;
      if (!candidate) {
        const reusable = prior
          && prior.referenceId === planned.referenceId
          && prior.sourceBlockId === planned.sourceBlockId
          && normalizeRelativePath(prior.targetRelativePath)
            === normalizeRelativePath(planned.targetRelativePath)
          && currentHash === prior.contentHash;
        if (!reusable) {
          throw new SafePageCommitError(
            "MISSING_ASSET_CANDIDATE",
            "A required asset has no candidate or valid committed output.",
          );
        }
        requiredHashes.set(planned.referenceId, prior.contentHash);
      } else {
        requiredHashes.set(planned.referenceId, candidate.contentHash);
      }
      expectedActiveHashes.set(assetPathKey(planned.targetRelativePath), currentHash);
      expectedActivePaths.set(assetPathKey(planned.targetRelativePath), planned.targetRelativePath);
      plannedStates.push({ planned, candidate, currentHash });
    }

    const nextEntry = {
      projectId: page.projectId,
      pageId: page.pageId,
      ownershipId: previous?.ownershipId || this.randomId(),
      targetRelativePath: page.targetRelativePath,
      generatedHash: page.generatedHash,
      sourceMap: page.sourceMap,
      assets: buildNextAssets(previous, plan, requiredHashes),
    };
    validateManifest({ version: 1, pages: [nextEntry] });

    const changedAssets = plannedStates.filter((state) =>
      state.candidate && state.currentHash !== state.candidate.contentHash);
    const pageChanged = currentPageHash !== page.generatedHash;
    if (changedAssets.length === 0 && !pageChanged) {
      if (!await this.entryIsActive(root, nextEntry)) {
        return { status: "conflict", reason: "unexpected_local_edit" };
      }
      if (this.entriesEqual(previous, nextEntry)) {
        return { status: "unchanged", generatedHash: page.generatedHash };
      }
      await this.saveManifest(root, withEntry(manifest, nextEntry));
      return { status: "committed", generatedHash: page.generatedHash, metadataOnly: true };
    }

    const files = [];
    for (const state of changedAssets) {
      const targetDirectory = path.dirname(state.planned.targetRelativePath);
      await this.ensureDirectory(root, targetDirectory);
      const basename = path.basename(state.planned.targetRelativePath);
      files.push({
        kind: "asset",
        referenceId: state.planned.referenceId,
        sourceBlockId: state.planned.sourceBlockId,
        targetRelativePath: normalizeRelativePath(state.planned.targetRelativePath),
        stagedRelativePath: path.join(
          targetDirectory,
          `.${basename}.docnest-stage-${this.randomId()}`,
        ),
        backupRelativePath: state.currentHash === null
          ? null
          : path.join(targetDirectory, `.${basename}.docnest-backup-${this.randomId()}`),
        previousHash: state.currentHash,
        candidateHash: state.candidate.contentHash,
        content: state.candidate.bytes,
      });
    }
    if (pageChanged) {
      const targetDirectory = path.dirname(page.targetRelativePath);
      await this.ensureDirectory(root, targetDirectory);
      const basename = path.basename(page.targetRelativePath);
      files.push({
        kind: "page",
        targetRelativePath: page.targetRelativePath,
        stagedRelativePath: path.join(
          targetDirectory,
          `.${basename}.docnest-stage-${this.randomId()}`,
        ),
        backupRelativePath: currentPageHash === null
          ? null
          : path.join(targetDirectory, `.${basename}.docnest-backup-${this.randomId()}`),
        previousHash: currentPageHash,
        candidateHash: page.generatedHash,
        content: page.markdown,
      });
    }

    const intentFiles = files.map(({ content, ...file }) => file);
    const intent = {
      version: 2,
      kind: "page_asset_bundle",
      projectId: page.projectId,
      pageId: page.pageId,
      previousEntry: previous,
      nextEntry,
      files: intentFiles,
      completed: [],
    };
    const intentPath = this.statePath(root, INTENT_FILE);
    const stagedPaths = [];
    let intentWritten = false;
    try {
      for (const file of files) {
        if (file.backupRelativePath !== null) {
          await this.assertSafeExistingPath(root, file.backupRelativePath);
          if (await this.hashManagedFile(this.resolveTarget(root, file.backupRelativePath)) !== null) {
            throw new SafePageCommitError(
              "UNMANAGED_TARGET_COLLISION",
              "A managed backup target already exists.",
            );
          }
        }
        const stagedPath = this.resolveTarget(root, file.stagedRelativePath);
        await this.writeExclusiveFile(stagedPath, file.content);
        stagedPaths.push(stagedPath);
        if (await this.hashManagedFile(stagedPath) !== file.candidateHash) {
          throw new SafePageCommitError("STAGED_WRITE_INVALID", "Staged bundle validation failed.");
        }
      }
      await this.atomicJsonWrite(intentPath, intent);
      intentWritten = true;

      for (const [targetKey, expectedHash] of expectedActiveHashes) {
        const relativePath = expectedActivePaths.get(targetKey);
        await this.assertSafeExistingPath(root, relativePath);
        const activeHash = await this.hashManagedFile(this.resolveTarget(root, relativePath));
        if (activeHash !== expectedHash) {
          await this.cleanupBundleFiles(root, this.validateBundleIntent(intent));
          await this.fs.rm(intentPath, { force: true });
          intentWritten = false;
          return {
            status: conflictDecision ? "conflict_changed" : "conflict",
            reason: "unexpected_local_edit",
            currentHash: activeHash,
          };
        }
      }

      try {
        for (const file of files) {
          const targetPath = this.resolveTarget(root, file.targetRelativePath);
          await this.assertSafeExistingPath(root, file.targetRelativePath);
          if (file.previousHash !== null) {
            const backupPath = this.resolveTarget(root, file.backupRelativePath);
            if (await this.hashManagedFile(backupPath) !== null) {
              throw new SafePageCommitError(
                "UNMANAGED_TARGET_COLLISION",
                "A managed backup target appeared during activation.",
              );
            }
            await this.fs.rename(targetPath, backupPath);
          }
          await this.fs.rename(this.resolveTarget(root, file.stagedRelativePath), targetPath);
          if (await this.hashManagedFile(targetPath) !== file.candidateHash) {
            throw new SafePageCommitError("RECOVERY_REQUIRED", "Activated bundle output is invalid.");
          }
          intent.completed.push(file.targetRelativePath);
          await this.atomicJsonWrite(intentPath, intent);
        }
      } catch (error) {
        const recovery = await this.recoverBundleLocked(root, intent);
        if (recovery.status === "recovered") {
          return { status: "committed", generatedHash: page.generatedHash, recovered: true };
        }
        if (recovery.status === "conflict") return recovery;
        throw new SafePageCommitError(
          "ACTIVATION_FAILED",
          "The staged page bundle could not be activated and was rolled back.",
          { cause: error },
        );
      }

      if (!await this.entryIsActive(root, nextEntry)) {
        throw new SafePageCommitError("RECOVERY_REQUIRED", "The active page bundle is incomplete.");
      }
      try {
        await this.saveManifest(root, withEntry(manifest, nextEntry));
      } catch (error) {
        throw new SafePageCommitError(
          "COMMIT_INTERRUPTED",
          "The page bundle is active but manifest advancement requires recovery.",
          { cause: error },
        );
      }

      let recoveryPending = false;
      try {
        await this.cleanupBundleFiles(root, this.validateBundleIntent(intent));
        await this.fs.rm(intentPath, { force: true });
      } catch {
        recoveryPending = true;
      }
      return {
        status: "committed",
        generatedHash: page.generatedHash,
        ...(recoveryPending ? { recoveryPending: true } : {}),
      };
    } catch (error) {
      if (!intentWritten) {
        for (const stagedPath of stagedPaths) {
          await this.fs.rm(stagedPath, { force: true }).catch(() => {});
        }
      }
      throw error;
    }
  }
};
