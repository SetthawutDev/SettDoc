/*
 * Purpose: Validates retirement authority and preserves recoverable managed output during cleanup.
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
  isMissing,
  normalizeRelativePath,
  validateManifest,
  manifestAssets,
  findEntry,
  withoutEntryAndContent,
  normalizeRemovalAssets,
  assetPathKey,
} = require("./shared.cjs");

module.exports = {
// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
validateRemovalIntent(intent) {
    if (!intent || intent.version !== 4 || intent.kind !== "managed_page_removal"
      || typeof intent.projectId !== "string" || !intent.projectId
      || typeof intent.pageId !== "string" || !intent.pageId
      || !intent.previousEntry || typeof intent.previousEntry !== "object"
      || !intent.authority || typeof intent.authority !== "object"
      || !Array.isArray(intent.files) || !Array.isArray(intent.completed)) {
      throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored removal metadata is invalid.");
    }
    validateManifest({ version: 1, pages: [intent.previousEntry] });
    if (intent.previousEntry.projectId !== intent.projectId
      || intent.previousEntry.pageId !== intent.pageId
      || typeof intent.previousEntry.ownershipId !== "string"
      || !intent.previousEntry.ownershipId) {
      throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored removal identity is invalid.");
    }
    if (Object.keys(intent.authority).some((key) => ![
      "rootPageId", "completedAt", "generation",
    ].includes(key))
      || typeof intent.authority.rootPageId !== "string" || !intent.authority.rootPageId
      || typeof intent.authority.completedAt !== "string" || !intent.authority.completedAt
      || !Number.isInteger(intent.authority.generation) || intent.authority.generation <= 0) {
      throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored removal authority is invalid.");
    }

    const sourcePaths = new Set();
    const recoveryPaths = new Set();
    const files = intent.files.map((file) => {
      const allowed = file?.kind === "page"
        ? new Set(["kind", "sourceRelativePath", "recoveryRelativePath", "contentHash"])
        : new Set([
          "kind", "assetReferenceId", "sourceRelativePath", "recoveryRelativePath", "contentHash",
        ]);
      if (!file || typeof file !== "object" || Array.isArray(file)
        || (file.kind !== "page" && file.kind !== "asset")
        || Object.keys(file).some((key) => !allowed.has(key))
        || Object.keys(file).length !== allowed.size
        || (file.kind === "asset"
          && (typeof file.assetReferenceId !== "string" || !file.assetReferenceId))
        || !HASH_PATTERN.test(file.contentHash || "")) {
        throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored removal file metadata is invalid.");
      }
      const sourceRelativePath = normalizeRelativePath(file.sourceRelativePath);
      const recoveryRelativePath = normalizeRelativePath(file.recoveryRelativePath);
      if (path.dirname(sourceRelativePath) !== path.dirname(recoveryRelativePath)
        || !path.basename(recoveryRelativePath).startsWith(
          `.${path.basename(sourceRelativePath)}.docnest-remove-`,
        )) {
        throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored removal paths are invalid.");
      }
      const sourceKey = assetPathKey(sourceRelativePath);
      const recoveryKey = assetPathKey(recoveryRelativePath);
      if (sourcePaths.has(sourceKey) || recoveryPaths.has(recoveryKey)) {
        throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored removal paths are duplicated.");
      }
      sourcePaths.add(sourceKey);
      recoveryPaths.add(recoveryKey);
      return { ...file, sourceRelativePath, recoveryRelativePath };
    });
    if (files.filter((file) => file.kind === "page").length !== 1) {
      throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored removal page metadata is invalid.");
    }
    const pageFile = files.find((file) => file.kind === "page");
    if (pageFile.sourceRelativePath !== intent.previousEntry.targetRelativePath
      || pageFile.contentHash !== intent.previousEntry.generatedHash) {
      throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored removal page ownership is invalid.");
    }
    const expectedAssets = manifestAssets(intent.previousEntry)
      .map((asset) => `${asset.referenceId}\u0000${asset.targetRelativePath}\u0000${asset.contentHash}`)
      .sort();
    const intentAssets = files.filter((file) => file.kind === "asset")
      .map((file) => `${file.assetReferenceId}\u0000${file.sourceRelativePath}\u0000${file.contentHash}`)
      .sort();
    if (JSON.stringify(expectedAssets) !== JSON.stringify(intentAssets)) {
      throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored removal asset ownership is invalid.");
    }
    const completed = new Set(intent.completed.map((item) => assetPathKey(item)));
    if (completed.size !== intent.completed.length
      || [...completed].some((item) => !sourcePaths.has(item))) {
      throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored removal progress is invalid.");
    }
    return { ...intent, files, completed: [...intent.completed] };
  },

removalAuthorityMatches(manifest, candidate) {
    const project = (manifest.projects || []).find((item) =>
      item.projectId === candidate.projectId) || null;
    if (!project
      || project.rootPageId !== candidate.evidence.rootPageId
      || project.lastFullReconciliationAt !== candidate.evidence.completedAt
      || project.fullReconciliationGeneration !== candidate.evidence.generation
      || project.lastHierarchyDiscovery?.complete !== true
      || project.lastHierarchyDiscovery.completedAt !== candidate.evidence.completedAt
      || project.authoritativeHierarchy.some((page) => page.pageId === candidate.pageId)
      || candidate.pageId === project.rootPageId) {
      return null;
    }
    return project;
  },

removalEntryMatches(entry, candidate) {
    if (!entry
      || entry.projectId !== candidate.projectId
      || entry.pageId !== candidate.pageId
      || entry.ownershipId !== candidate.priorCommitted.ownershipId
      || entry.targetRelativePath !== candidate.priorManagedPath
      || entry.generatedHash !== candidate.priorCommitted.generatedHash) {
      return false;
    }
    const currentAssets = normalizeRemovalAssets(manifestAssets(entry));
    return JSON.stringify(currentAssets) === JSON.stringify(candidate.priorCommitted.assets);
  },

async cleanupRemovalDirectories(root, intent) {
    const directories = new Set();
    for (const file of intent.files) {
      let directory = path.dirname(file.sourceRelativePath);
      while (directory !== "." && directory !== "") {
        directories.add(directory);
        const parent = path.dirname(directory);
        if (parent === directory) break;
        directory = parent;
      }
    }
    const deepestFirst = [...directories].sort((left, right) => {
      const depth = (value) => value.split(path.sep).length;
      return depth(right) - depth(left) || right.localeCompare(left);
    });
    for (const relativeDirectory of deepestFirst) {
      const directoryPath = this.resolveTarget(root, path.join(relativeDirectory, ".keep"));
      const resolvedDirectory = path.dirname(directoryPath);
      try {
        const status = await this.fs.lstat(resolvedDirectory);
        if (status.isSymbolicLink() || !status.isDirectory()) {
          throw new SafePageCommitError("UNSAFE_PATH", "A removal directory is not a real directory.");
        }
        await this.fs.rmdir(resolvedDirectory);
      } catch (error) {
        if (isMissing(error) || error?.code === "ENOTEMPTY" || error?.code === "EEXIST") continue;
        throw error;
      }
    }
  },

// Restart decisions must follow durable evidence; an uncertain or partial mutation cannot be
// promoted to a successful commit.
async recoverRemovalLocked(root, rawIntent) {
    const intent = this.validateRemovalIntent(rawIntent);
    const intentPath = this.statePath(root, INTENT_FILE);
    const manifest = await this.loadManifest(root);
    const committed = findEntry(manifest, intent.projectId, intent.pageId);
    const manifestIsPrevious = this.entriesEqual(committed, intent.previousEntry);
    const project = (manifest.projects || []).find((item) => item.projectId === intent.projectId);
    const authorityMatches = project
      && project.rootPageId === intent.authority.rootPageId
      && project.lastFullReconciliationAt === intent.authority.completedAt
      && project.fullReconciliationGeneration === intent.authority.generation
      && project.lastHierarchyDiscovery?.complete === true
      && project.lastHierarchyDiscovery.completedAt === intent.authority.completedAt
      && !project.authoritativeHierarchy.some((page) => page.pageId === intent.pageId);
    const manifestIsRemoved = committed === null
      && authorityMatches
      && !project.content.some((page) => page.pageId === intent.pageId);
    if (!manifestIsPrevious && !manifestIsRemoved) {
      return { status: "conflict", reason: "ambiguous_recovery_state" };
    }

    if (manifestIsPrevious) {
      for (const file of intent.files) {
        await this.assertSafeExistingPath(root, file.sourceRelativePath);
        await this.assertSafeExistingPath(root, file.recoveryRelativePath);
        const activeHash = await this.hashManagedFile(this.resolveTarget(root, file.sourceRelativePath));
        const recoveryHash = await this.hashManagedFile(this.resolveTarget(root, file.recoveryRelativePath));
        if (activeHash === file.contentHash && recoveryHash === null) continue;
        if (activeHash === null && recoveryHash === file.contentHash) {
          await this.ensureDirectory(root, path.dirname(file.sourceRelativePath));
          await this.fs.rename(
            this.resolveTarget(root, file.recoveryRelativePath),
            this.resolveTarget(root, file.sourceRelativePath),
          );
          continue;
        }
        return { status: "conflict", reason: "ambiguous_recovery_state" };
      }
      if (!await this.entryIsActive(root, intent.previousEntry)) {
        return { status: "conflict", reason: "ambiguous_recovery_state" };
      }
      await this.fs.rm(intentPath, { force: true });
      return {
        status: "rolled_back",
        operation: "managed_removal",
        projectId: intent.projectId,
        pageId: intent.pageId,
      };
    }

    for (const file of intent.files) {
      await this.assertSafeExistingPath(root, file.sourceRelativePath);
      await this.assertSafeExistingPath(root, file.recoveryRelativePath);
      const activeHash = await this.hashManagedFile(this.resolveTarget(root, file.sourceRelativePath));
      const recoveryPath = this.resolveTarget(root, file.recoveryRelativePath);
      const recoveryHash = await this.hashManagedFile(recoveryPath);
      if (activeHash !== null || (recoveryHash !== null && recoveryHash !== file.contentHash)) {
        return { status: "conflict", reason: "ambiguous_recovery_state" };
      }
      if (recoveryHash === file.contentHash) await this.fs.rm(recoveryPath, { force: true });
    }
    await this.cleanupRemovalDirectories(root, intent);
    await this.fs.rm(intentPath, { force: true });
    return {
      status: "recovered",
      operation: "managed_removal",
      projectId: intent.projectId,
      pageId: intent.pageId,
      filesRemoved: intent.files.length,
    };
  },

async removeManagedPageLocked(root, candidate, ownershipEvidence = null) {
    const manifest = await this.loadManifest(root);
    if (!this.removalAuthorityMatches(manifest, candidate)) {
      return { status: "stale_evidence", projectId: candidate.projectId, pageId: candidate.pageId };
    }
    const previous = findEntry(manifest, candidate.projectId, candidate.pageId);
    if (!this.removalEntryMatches(previous, candidate)) {
      return { status: "stale_evidence", projectId: candidate.projectId, pageId: candidate.pageId };
    }
    if (ownershipEvidence && JSON.stringify(previous) !== JSON.stringify(ownershipEvidence.entry)) {
      return { status: "stale_evidence" };
    }
    if (previous.conflict) {
      return {
        status: "conflict",
        reason: "protected_conflict",
        projectId: candidate.projectId,
        pageId: candidate.pageId,
      };
    }

    const files = [
      {
        kind: "page",
        sourceRelativePath: previous.targetRelativePath,
        contentHash: previous.generatedHash,
      },
      ...manifestAssets(previous).map((asset) => ({
        kind: "asset",
        assetReferenceId: asset.referenceId,
        sourceRelativePath: asset.targetRelativePath,
        contentHash: asset.contentHash,
      })),
    ];
    for (const file of files) {
      await this.assertSafeExistingPath(root, file.sourceRelativePath);
      if (ownershipEvidence) {
        const metadata = this.safeManagedMutationCommitter.metadata;
        const safe = await metadata.safeFilesystem(root);
        const actual = await metadata.observeFile(root, file.sourceRelativePath, safe);
        const known = ownershipEvidence.files[file.sourceRelativePath];
        if (!actual || !known || actual.identity.device !== known.device || actual.identity.inode !== known.inode) {
          return { status: "conflict", reason: "ownership_changed" };
        }
        file.contentHash = actual.sha256;
      }
      const currentHash = await this.hashManagedFile(this.resolveTarget(root, file.sourceRelativePath));
      if (currentHash !== file.contentHash) {
        return {
          status: "conflict",
          reason: "unexpected_local_edit",
          projectId: candidate.projectId,
          pageId: candidate.pageId,
          fileKind: file.kind,
          ...(file.kind === "asset" ? { assetReferenceId: file.assetReferenceId } : {}),
        };
      }
    }

    const nextManifest = withoutEntryAndContent(manifest, candidate.projectId, candidate.pageId);
    validateManifest(nextManifest);
    if (this.safeManagedMutationCommitter) {
      return this.safeManagedMutationCommitter.commit({
        storageRoot: root,
        operation: ownershipEvidence ? "authoritative_removal" : "managed_removal",
        projectId: candidate.projectId,
        pageId: candidate.pageId,
        expectedManifest: manifest,
        nextManifest,
        previousEntry: previous,
        nextEntry: null,
        authority: {
          rootPageId: candidate.evidence.rootPageId,
          completedAt: candidate.evidence.completedAt,
          generation: candidate.evidence.generation,
        },
        files: files.map((file) => ({
          ...file,
          referenceId: file.assetReferenceId ?? null,
        })),
      });
    }

    const intentFiles = files.map((file) => {
      const directory = path.dirname(file.sourceRelativePath);
      const basename = path.basename(file.sourceRelativePath);
      return {
        ...file,
        recoveryRelativePath: path.join(
          directory,
          `.${basename}.docnest-remove-${this.randomId()}`,
        ),
      };
    });
    for (const file of intentFiles) {
      await this.assertSafeExistingPath(root, file.recoveryRelativePath);
      if (await this.hashManagedFile(this.resolveTarget(root, file.recoveryRelativePath)) !== null) {
        return {
          status: "conflict",
          reason: "unmanaged_target_collision",
          projectId: candidate.projectId,
          pageId: candidate.pageId,
          fileKind: file.kind,
        };
      }
    }

    const intent = {
      version: 4,
      kind: "managed_page_removal",
      projectId: candidate.projectId,
      pageId: candidate.pageId,
      previousEntry: previous,
      authority: {
        rootPageId: candidate.evidence.rootPageId,
        completedAt: candidate.evidence.completedAt,
        generation: candidate.evidence.generation,
      },
      files: intentFiles,
      completed: [],
    };
    const intentPath = this.statePath(root, INTENT_FILE);
    await this.atomicJsonWrite(intentPath, intent);

    try {
      for (const file of intentFiles) {
        const sourcePath = this.resolveTarget(root, file.sourceRelativePath);
        const recoveryPath = this.resolveTarget(root, file.recoveryRelativePath);
        if (await this.hashManagedFile(sourcePath) !== file.contentHash
          || await this.hashManagedFile(recoveryPath) !== null) {
          throw new SafePageCommitError("LOCAL_CONFLICT", "Managed removal input changed.");
        }
        await this.fs.rename(sourcePath, recoveryPath);
        if (await this.hashManagedFile(sourcePath) !== null
          || await this.hashManagedFile(recoveryPath) !== file.contentHash) {
          throw new SafePageCommitError("RECOVERY_REQUIRED", "Managed removal activation is incomplete.");
        }
        intent.completed.push(file.sourceRelativePath);
        await this.atomicJsonWrite(intentPath, intent);
      }
      for (const file of intentFiles) {
        if (await this.hashManagedFile(this.resolveTarget(root, file.sourceRelativePath)) !== null
          || await this.hashManagedFile(this.resolveTarget(root, file.recoveryRelativePath))
            !== file.contentHash) {
          throw new SafePageCommitError("RECOVERY_REQUIRED", "Managed removal activation is incomplete.");
        }
      }
      await this.saveManifest(root, nextManifest);
    } catch (error) {
      const recovery = await this.recoverRemovalLocked(root, intent);
      if (recovery.status === "conflict") return recovery;
      if (error?.code === "LOCAL_CONFLICT") {
        return {
          status: "conflict",
          reason: "unexpected_local_edit",
          projectId: candidate.projectId,
          pageId: candidate.pageId,
        };
      }
      throw new SafePageCommitError(
        "REMOVAL_FAILED",
        "Managed page removal could not reach a committed state.",
        { cause: error },
      );
    }

    let recoveryPending = false;
    try {
      const recovery = await this.recoverRemovalLocked(root, intent);
      recoveryPending = recovery.status === "conflict";
    } catch {
      recoveryPending = true;
    }
    return {
      status: "removed",
      projectId: candidate.projectId,
      pageId: candidate.pageId,
      filesRemoved: intentFiles.length,
      ...(recoveryPending ? { recoveryPending: true } : {}),
    };
  }
};
