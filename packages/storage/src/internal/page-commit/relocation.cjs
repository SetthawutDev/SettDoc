/*
 * Purpose: Moves managed output only after validating both prior ownership and destination evidence.
 * Used by:
 *   - packages/storage/src/safe-page-commit.cjs
 */
"use strict";
const {
  fs,
  path,
  INTENT_FILE,
  HASH_PATTERN,
  SafePageCommitError,
  sha256,
  normalizeRelativePath,
  validateManifest,
  manifestAssets,
  findEntry,
  withEntry,
  assetPathKey,
} = require("./shared.cjs");

module.exports = {
// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
validateRelocationIntent(intent) {
    if (!intent || intent.version !== 3 || intent.kind !== "page_bundle_relocation"
      || typeof intent.projectId !== "string" || !intent.projectId
      || typeof intent.pageId !== "string" || !intent.pageId
      || !intent.previousEntry || typeof intent.previousEntry !== "object"
      || !intent.nextEntry || typeof intent.nextEntry !== "object"
      || !Array.isArray(intent.files) || !Array.isArray(intent.completed)) {
      throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored relocation metadata is invalid.");
    }
    validateManifest({ version: 1, pages: [intent.previousEntry] });
    validateManifest({ version: 1, pages: [intent.nextEntry] });
    if (intent.previousEntry.projectId !== intent.projectId
      || intent.previousEntry.pageId !== intent.pageId
      || intent.nextEntry.projectId !== intent.projectId
      || intent.nextEntry.pageId !== intent.pageId) {
      throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored relocation identity is invalid.");
    }

    const targets = new Set();
    const sources = new Set();
    const files = intent.files.map((file) => {
      if (!file || typeof file !== "object" || Array.isArray(file)
        || Object.keys(file).some((key) => ![
          "kind", "sourceRelativePath", "targetRelativePath", "stagedRelativePath", "contentHash",
        ].includes(key))
        || (file.kind !== "page" && file.kind !== "asset")
        || !HASH_PATTERN.test(file.contentHash || "")) {
        throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored relocation file metadata is invalid.");
      }
      const sourceRelativePath = normalizeRelativePath(file.sourceRelativePath);
      const targetRelativePath = normalizeRelativePath(file.targetRelativePath);
      const stagedRelativePath = normalizeRelativePath(file.stagedRelativePath);
      if (path.dirname(stagedRelativePath) !== path.dirname(targetRelativePath)
        || !path.basename(stagedRelativePath).startsWith(
          `.${path.basename(targetRelativePath)}.docnest-relocate-`,
        )) {
        throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored relocation paths are invalid.");
      }
      const sourceKey = assetPathKey(sourceRelativePath);
      const targetKey = assetPathKey(targetRelativePath);
      if (sources.has(sourceKey) || targets.has(targetKey)) {
        throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored relocation paths are duplicated.");
      }
      sources.add(sourceKey);
      targets.add(targetKey);
      return { ...file, sourceRelativePath, targetRelativePath, stagedRelativePath };
    });
    const completed = new Set(intent.completed.map((item) => assetPathKey(item)));
    if (completed.size !== intent.completed.length
      || [...completed].some((item) => !targets.has(item))) {
      throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored relocation progress is invalid.");
    }
    return { ...intent, files, completed: [...intent.completed] };
  },

async removeRelocationCopy(root, relativePath, expectedHash) {
    await this.assertSafeExistingPath(root, relativePath);
    const filePath = this.resolveTarget(root, relativePath);
    const activeHash = await this.hashManagedFile(filePath);
    if (activeHash !== null && activeHash !== expectedHash) {
      throw new SafePageCommitError("RECOVERY_REQUIRED", "Relocation output was modified unexpectedly.");
    }
    if (activeHash !== null) await this.fs.rm(filePath, { force: true });
  },

// Restart decisions must follow durable evidence; an uncertain or partial mutation cannot be
// promoted to a successful commit.
async recoverRelocationLocked(root, rawIntent) {
    const intent = this.validateRelocationIntent(rawIntent);
    const intentPath = this.statePath(root, INTENT_FILE);
    const manifest = await this.loadManifest(root);
    const committed = findEntry(manifest, intent.projectId, intent.pageId);
    const manifestIsPrevious = this.entriesEqual(committed, intent.previousEntry);
    const manifestIsNext = this.entriesEqual(committed, intent.nextEntry);
    if (!manifestIsPrevious && !manifestIsNext) {
      return { status: "conflict", reason: "ambiguous_recovery_state" };
    }

    if (manifestIsPrevious) {
      if (!await this.entryIsActive(root, intent.previousEntry)) {
        return { status: "conflict", reason: "ambiguous_recovery_state" };
      }
      try {
        for (const file of intent.files) {
          await this.removeRelocationCopy(root, file.targetRelativePath, file.contentHash);
          await this.removeRelocationCopy(root, file.stagedRelativePath, file.contentHash);
        }
      } catch {
        return { status: "conflict", reason: "ambiguous_recovery_state" };
      }
      await this.fs.rm(intentPath, { force: true });
      return { status: "rolled_back" };
    }

    if (!await this.entryIsActive(root, intent.nextEntry)) {
      return { status: "conflict", reason: "ambiguous_recovery_state" };
    }
    try {
      for (const file of intent.files) {
        await this.removeRelocationCopy(root, file.sourceRelativePath, file.contentHash);
        await this.removeRelocationCopy(root, file.stagedRelativePath, file.contentHash);
      }
    } catch {
      return { status: "conflict", reason: "ambiguous_recovery_state" };
    }
    await this.fs.rm(intentPath, { force: true });
    return { status: "recovered", generatedHash: intent.nextEntry.generatedHash };
  },

async relocatePageLocked(root, request) {
    const manifest = await this.loadManifest(root);
    const previous = findEntry(manifest, request.projectId, request.pageId);
    if (!previous) {
      throw new SafePageCommitError("PAGE_NOT_COMMITTED", "The page has no committed output to relocate.");
    }
    if (previous.targetRelativePath === request.targetRelativePath) {
      return { status: "unchanged", generatedHash: previous.generatedHash };
    }
    if (request.ownershipEvidence && JSON.stringify(previous) !== JSON.stringify(request.ownershipEvidence.entry)) {
      return { status: "conflict", reason: "stale_evidence" };
    }
    if (!request.ownershipEvidence && !await this.entryIsActive(root, previous)) {
      return { status: "conflict", reason: "unexpected_local_edit" };
    }

    const nextPageDirectory = path.dirname(request.targetRelativePath);
    const requiredAssets = manifestAssets(previous).filter((asset) => asset.required);
    const movedAssets = requiredAssets.map((asset) => ({
      ...asset,
      targetRelativePath: path.join(
        nextPageDirectory,
        "assets",
        path.basename(asset.targetRelativePath),
      ),
    }));
    const nextEntry = {
      ...previous,
      targetRelativePath: request.targetRelativePath,
      assets: [
        ...manifestAssets(previous).filter((asset) => !asset.required),
        ...movedAssets,
      ].sort((left, right) => {
        const leftKey = `${left.targetRelativePath}\u0000${left.referenceId}`;
        const rightKey = `${right.targetRelativePath}\u0000${right.referenceId}`;
        return leftKey === rightKey ? 0 : leftKey < rightKey ? -1 : 1;
      }),
    };
    if (nextEntry.assets.length === 0) delete nextEntry.assets;

    const nextManifest = withEntry(manifest, nextEntry);
    validateManifest(nextManifest);
    const oldOwnedKeys = new Set([
      assetPathKey(previous.targetRelativePath),
      ...manifestAssets(previous).map((asset) => assetPathKey(asset.targetRelativePath)),
    ]);
    const otherOwnedKeys = new Set();
    for (const entry of manifest.pages) {
      if (entry.projectId === request.projectId && entry.pageId === request.pageId) continue;
      otherOwnedKeys.add(assetPathKey(entry.targetRelativePath));
      for (const asset of manifestAssets(entry)) otherOwnedKeys.add(assetPathKey(asset.targetRelativePath));
    }

    const files = [
      {
        kind: "page",
        sourceRelativePath: previous.targetRelativePath,
        targetRelativePath: request.targetRelativePath,
        contentHash: previous.generatedHash,
      },
      ...requiredAssets.map((asset) => ({
        kind: "asset",
        sourceRelativePath: asset.targetRelativePath,
        targetRelativePath: movedAssets.find((item) => item.referenceId === asset.referenceId)
          .targetRelativePath,
        contentHash: asset.contentHash,
      })),
    ].filter((file) => assetPathKey(file.sourceRelativePath) !== assetPathKey(file.targetRelativePath));

    if (request.ownershipEvidence) {
      const metadata = this.safeManagedMutationCommitter.metadata;
      const safe = await metadata.safeFilesystem(root);
      for (const file of files) {
        const actual = await metadata.observeFile(root, file.sourceRelativePath, safe);
        const known = request.ownershipEvidence.files[file.sourceRelativePath];
        if (!actual || !known || actual.identity.device !== known.device || actual.identity.inode !== known.inode) {
          return { status: "conflict", reason: "ownership_changed" };
        }
        file.contentHash = actual.sha256;
      }
    }

    for (const file of files) {
      const targetKey = assetPathKey(file.targetRelativePath);
      if (otherOwnedKeys.has(targetKey)) {
        return { status: "conflict", reason: "managed_target_collision" };
      }
      await this.assertSafeExistingPath(root, file.targetRelativePath);
      const currentHash = await this.hashManagedFile(this.resolveTarget(root, file.targetRelativePath));
      if (currentHash !== null && !oldOwnedKeys.has(targetKey)) {
        return { status: "conflict", reason: "unmanaged_target_collision" };
      }
    }

    if (this.safeManagedMutationCommitter) {
      return this.safeManagedMutationCommitter.commit({
        storageRoot: root,
        operation: "relocation",
        projectId: request.projectId,
        pageId: request.pageId,
        expectedManifest: manifest,
        nextManifest,
        previousEntry: previous,
        nextEntry,
        authority: null,
        files: files.map((file) => ({
          kind: file.kind,
          referenceId: file.kind === "asset"
            ? requiredAssets.find((asset) => asset.targetRelativePath === file.sourceRelativePath)
              ?.referenceId || null
            : null,
          sourceRelativePath: file.sourceRelativePath,
          destinationRelativePath: file.targetRelativePath,
          contentHash: file.contentHash,
        })),
      });
    }

    const intentFiles = files.map((file) => {
      const targetDirectory = path.dirname(file.targetRelativePath);
      const basename = path.basename(file.targetRelativePath);
      return {
        ...file,
        stagedRelativePath: path.join(
          targetDirectory,
          `.${basename}.docnest-relocate-${this.randomId()}`,
        ),
      };
    });
    const intent = {
      version: 3,
      kind: "page_bundle_relocation",
      projectId: request.projectId,
      pageId: request.pageId,
      previousEntry: previous,
      nextEntry,
      files: intentFiles,
      completed: [],
    };
    const intentPath = this.statePath(root, INTENT_FILE);
    await this.atomicJsonWrite(intentPath, intent);
    try {
      for (const file of intentFiles) {
        await this.ensureDirectory(root, path.dirname(file.targetRelativePath));
        const sourcePath = this.resolveTarget(root, file.sourceRelativePath);
        if (await this.hashManagedFile(sourcePath) !== file.contentHash) {
          throw new SafePageCommitError("LOCAL_CONFLICT", "Managed relocation source changed.");
        }
        const stagedPath = this.resolveTarget(root, file.stagedRelativePath);
        await this.writeExclusiveFile(stagedPath, await this.fs.readFile(sourcePath));
        if (await this.hashManagedFile(stagedPath) !== file.contentHash) {
          throw new SafePageCommitError("STAGED_WRITE_INVALID", "Staged relocation validation failed.");
        }
      }
      for (const file of intentFiles) {
        if (await this.hashManagedFile(this.resolveTarget(root, file.sourceRelativePath))
          !== file.contentHash) {
          throw new SafePageCommitError("LOCAL_CONFLICT", "Managed relocation source changed.");
        }
        await this.fs.rename(
          this.resolveTarget(root, file.stagedRelativePath),
          this.resolveTarget(root, file.targetRelativePath),
        );
        intent.completed.push(file.targetRelativePath);
        await this.atomicJsonWrite(intentPath, intent);
      }
      if (!await this.entryIsActive(root, nextEntry)) {
        throw new SafePageCommitError("RECOVERY_REQUIRED", "Relocated page bundle is incomplete.");
      }
      await this.saveManifest(root, nextManifest);
    } catch (error) {
      const recovery = await this.recoverRelocationLocked(root, intent);
      if (recovery.status === "conflict") return recovery;
      throw new SafePageCommitError(
        "RELOCATION_FAILED",
        "The page bundle could not be relocated safely.",
        { cause: error },
      );
    }

    let recoveryPending = false;
    try {
      const recovery = await this.recoverRelocationLocked(root, intent);
      recoveryPending = recovery.status === "conflict";
    } catch {
      recoveryPending = true;
    }
    return {
      status: "committed",
      generatedHash: nextEntry.generatedHash,
      relocated: true,
      fromRelativePath: previous.targetRelativePath,
      toRelativePath: nextEntry.targetRelativePath,
      ...(recoveryPending ? { recoveryPending: true } : {}),
    };
  }
};
