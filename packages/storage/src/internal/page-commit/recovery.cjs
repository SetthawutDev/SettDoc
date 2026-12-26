/*
 * Purpose: Classifies interrupted operations from durable evidence and completes only proven transitions.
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
validateIntent(intent) {
    if (!intent || intent.version !== 1
      || typeof intent.projectId !== "string" || !intent.projectId
      || typeof intent.pageId !== "string" || !intent.pageId
      || typeof intent.targetRelativePath !== "string"
      || typeof intent.stagedRelativePath !== "string"
      || (intent.previousGeneratedHash !== null && !HASH_PATTERN.test(intent.previousGeneratedHash || ""))
      || !HASH_PATTERN.test(intent.candidateGeneratedHash || "")
      || !intent.nextEntry || typeof intent.nextEntry !== "object") {
      throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored recovery metadata is invalid.");
    }

    const target = normalizeRelativePath(intent.targetRelativePath);
    const staged = normalizeRelativePath(intent.stagedRelativePath);
    const expectedStagePrefix = `.${path.basename(target)}.docnest-stage-`;
    if (path.dirname(staged) !== path.dirname(target)
      || !path.basename(staged).startsWith(expectedStagePrefix)) {
      throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored recovery metadata is invalid.");
    }
    validateManifest({ version: 1, pages: [intent.nextEntry] });
    if (intent.nextEntry.projectId !== intent.projectId
      || intent.nextEntry.pageId !== intent.pageId
      || intent.nextEntry.targetRelativePath !== target
      || intent.nextEntry.generatedHash !== intent.candidateGeneratedHash) {
      throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored recovery metadata is invalid.");
    }
    return { ...intent, targetRelativePath: target, stagedRelativePath: staged };
  },

// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
validateBundleIntent(intent) {
    if (!intent || intent.version !== 2 || intent.kind !== "page_asset_bundle"
      || typeof intent.projectId !== "string" || !intent.projectId
      || typeof intent.pageId !== "string" || !intent.pageId
      || !intent.nextEntry || typeof intent.nextEntry !== "object"
      || (intent.previousEntry !== null && typeof intent.previousEntry !== "object")
      || !Array.isArray(intent.files) || !Array.isArray(intent.completed)) {
      throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored bundle recovery metadata is invalid.");
    }
    validateManifest({ version: 1, pages: [intent.nextEntry] });
    if (intent.previousEntry !== null) validateManifest({ version: 1, pages: [intent.previousEntry] });
    if (intent.nextEntry.projectId !== intent.projectId
      || intent.nextEntry.pageId !== intent.pageId
      || (intent.previousEntry !== null
        && (intent.previousEntry.projectId !== intent.projectId
          || intent.previousEntry.pageId !== intent.pageId))) {
      throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored bundle recovery metadata is invalid.");
    }

    const targets = new Set();
    const files = intent.files.map((input) => {
      if (!input || typeof input !== "object" || Array.isArray(input)) {
        throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored bundle file metadata is invalid.");
      }
      const allowed = input.kind === "page"
        ? new Set([
          "kind", "targetRelativePath", "stagedRelativePath", "backupRelativePath",
          "previousHash", "candidateHash",
        ])
        : new Set([
          "kind", "referenceId", "sourceBlockId", "targetRelativePath", "stagedRelativePath",
          "backupRelativePath", "previousHash", "candidateHash",
        ]);
      if ((input.kind !== "page" && input.kind !== "asset")
        || Object.keys(input).some((key) => !allowed.has(key))
        || Object.keys(input).length !== allowed.size
        || (input.kind === "asset"
          && (typeof input.referenceId !== "string" || !input.referenceId
            || typeof input.sourceBlockId !== "string" || !input.sourceBlockId))
        || (input.previousHash !== null && !HASH_PATTERN.test(input.previousHash || ""))
        || !HASH_PATTERN.test(input.candidateHash || "")) {
        throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored bundle file metadata is invalid.");
      }
      const targetRelativePath = normalizeRelativePath(input.targetRelativePath);
      const stagedRelativePath = normalizeRelativePath(input.stagedRelativePath);
      const backupRelativePath = input.backupRelativePath === null
        ? null
        : normalizeRelativePath(input.backupRelativePath);
      const directory = path.dirname(targetRelativePath);
      if (path.dirname(stagedRelativePath) !== directory
        || !path.basename(stagedRelativePath).startsWith(
          `.${path.basename(targetRelativePath)}.docnest-stage-`,
        )
        || (backupRelativePath !== null
          && (path.dirname(backupRelativePath) !== directory
            || !path.basename(backupRelativePath).startsWith(
              `.${path.basename(targetRelativePath)}.docnest-backup-`,
            )))) {
        throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored bundle paths are invalid.");
      }
      const targetKey = assetPathKey(targetRelativePath);
      if (targets.has(targetKey)) {
        throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored bundle targets are duplicated.");
      }
      targets.add(targetKey);
      return {
        ...input,
        targetRelativePath,
        stagedRelativePath,
        backupRelativePath,
      };
    });
    const pageFiles = files.filter((file) => file.kind === "page");
    if (pageFiles.length > 1) {
      throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored bundle page metadata is invalid.");
    }
    const completed = new Set(intent.completed);
    if (completed.size !== intent.completed.length
      || [...completed].some((target) => !targets.has(assetPathKey(target)))) {
      throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored bundle progress is invalid.");
    }
    return {
      ...intent,
      files,
      completed: [...intent.completed],
    };
  },

async cleanupBundleFiles(root, intent) {
    for (const file of intent.files) {
      const stagedPath = this.resolveTarget(root, file.stagedRelativePath);
      const stagedHash = await this.hashManagedFile(stagedPath);
      if (stagedHash !== null && stagedHash !== file.candidateHash) {
        throw new SafePageCommitError("RECOVERY_REQUIRED", "Staged bundle output is ambiguous.");
      }
      if (file.backupRelativePath !== null) {
        const backupPath = this.resolveTarget(root, file.backupRelativePath);
        const backupHash = await this.hashManagedFile(backupPath);
        if (backupHash !== null && backupHash !== file.previousHash) {
          throw new SafePageCommitError("RECOVERY_REQUIRED", "Bundle backup output is ambiguous.");
        }
        await this.fs.rm(backupPath, { force: true });
      }
      await this.fs.rm(stagedPath, { force: true });
    }
  },

// Restart decisions must follow durable evidence; an uncertain or partial mutation cannot be
// promoted to a successful commit.
async recoverBundleLocked(root, rawIntent) {
    const intentPath = this.statePath(root, INTENT_FILE);
    const intent = this.validateBundleIntent(rawIntent);
    const manifest = await this.loadManifest(root);
    const committed = findEntry(manifest, intent.projectId, intent.pageId);
    const manifestIsPrevious = this.entriesEqual(committed, intent.previousEntry);
    const manifestIsNext = this.entriesEqual(committed, intent.nextEntry);
    if (!manifestIsPrevious && !manifestIsNext) {
      return { status: "conflict", reason: "ambiguous_recovery_state" };
    }

    if (await this.entryIsActive(root, intent.nextEntry)) {
      if (manifestIsPrevious) {
        await this.saveManifest(root, withEntry(manifest, intent.nextEntry));
      }
      await this.cleanupBundleFiles(root, intent);
      await this.fs.rm(intentPath, { force: true });
      return { status: "recovered", generatedHash: intent.nextEntry.generatedHash };
    }
    if (manifestIsNext) {
      return { status: "conflict", reason: "ambiguous_recovery_state" };
    }

    const participantTargets = new Set(intent.files.map((file) => assetPathKey(file.targetRelativePath)));
    if (intent.previousEntry) {
      const conflictAssetHashes = new Map(
        (intent.previousEntry.conflict?.observedAssets || []).map((asset) => [
          assetPathKey(asset.targetRelativePath),
          asset.observedLocalHash,
        ]),
      );
      const untouched = [
        {
          targetRelativePath: intent.previousEntry.targetRelativePath,
          hash: intent.previousEntry.conflict
            ? intent.previousEntry.conflict.observedLocalHash
            : intent.previousEntry.generatedHash,
        },
        ...manifestAssets(intent.previousEntry)
          .filter((asset) => asset.required)
          .map((asset) => ({
            targetRelativePath: asset.targetRelativePath,
            hash: conflictAssetHashes.has(assetPathKey(asset.targetRelativePath))
              ? conflictAssetHashes.get(assetPathKey(asset.targetRelativePath))
              : asset.contentHash,
          })),
      ].filter((file) => !participantTargets.has(assetPathKey(file.targetRelativePath)));
      for (const file of untouched) {
        await this.assertSafeExistingPath(root, file.targetRelativePath);
        if (await this.hashManagedFile(this.resolveTarget(root, file.targetRelativePath)) !== file.hash) {
          return { status: "conflict", reason: "ambiguous_recovery_state" };
        }
      }
    }

    const states = [];
    for (const file of intent.files) {
      for (const relativePath of [
        file.targetRelativePath,
        file.stagedRelativePath,
        file.backupRelativePath,
      ].filter(Boolean)) {
        await this.assertSafeExistingPath(root, relativePath);
      }
      const activeHash = await this.hashManagedFile(this.resolveTarget(root, file.targetRelativePath));
      const stagedHash = await this.hashManagedFile(this.resolveTarget(root, file.stagedRelativePath));
      const backupHash = file.backupRelativePath === null
        ? null
        : await this.hashManagedFile(this.resolveTarget(root, file.backupRelativePath));
      const activeAllowed = activeHash === null
        || activeHash === file.previousHash
        || activeHash === file.candidateHash;
      const stagedAllowed = stagedHash === null || stagedHash === file.candidateHash;
      const backupAllowed = file.previousHash === null
        ? backupHash === null
        : backupHash === null || backupHash === file.previousHash;
      const restorable = file.previousHash === null
        ? activeHash === null || activeHash === file.candidateHash
        : activeHash === file.previousHash
          || ((activeHash === null || activeHash === file.candidateHash)
            && backupHash === file.previousHash);
      if (!activeAllowed || !stagedAllowed || !backupAllowed || !restorable) {
        return { status: "conflict", reason: "ambiguous_recovery_state" };
      }
      states.push({ file, activeHash, stagedHash, backupHash });
    }

    for (const state of [...states].reverse()) {
      const { file } = state;
      const targetPath = this.resolveTarget(root, file.targetRelativePath);
      const stagedPath = this.resolveTarget(root, file.stagedRelativePath);
      if (file.previousHash === null) {
        if (state.activeHash === file.candidateHash) await this.fs.rm(targetPath, { force: true });
      } else if (state.activeHash !== file.previousHash) {
        if (state.activeHash === file.candidateHash) await this.fs.rm(targetPath, { force: true });
        await this.fs.rename(this.resolveTarget(root, file.backupRelativePath), targetPath);
      }
      await this.fs.rm(stagedPath, { force: true });
      if (file.backupRelativePath !== null) {
        await this.fs.rm(this.resolveTarget(root, file.backupRelativePath), { force: true });
      }
    }
    if (intent.previousEntry) {
      const previousIsActive = intent.previousEntry.conflict
        ? await this.conflictFilesStillMatch(root, intent.previousEntry, intent.previousEntry.conflict)
        : await this.entryIsActive(root, intent.previousEntry);
      if (!previousIsActive) {
        return { status: "conflict", reason: "ambiguous_recovery_state" };
      }
    }
    await this.fs.rm(intentPath, { force: true });
    return { status: "rolled_back" };
  },

// Restart decisions must follow durable evidence; an uncertain or partial mutation cannot be
// promoted to a successful commit.
async recoverLocked(root) {
    const intentPath = this.statePath(root, INTENT_FILE);
    const rawIntent = await this.readJson(intentPath, null);
    if (!rawIntent) {
      if (!this.safeSinglePageCommitter && !this.safeManagedMutationCommitter) {
        return { status: "none" };
      }
      const pageResults = this.safeSinglePageCommitter
        ? await this.safeSinglePageCommitter.recover({ storageRoot: root })
        : [];
      const mutationResults = this.safeManagedMutationCommitter
        ? await this.safeManagedMutationCommitter.recover({ storageRoot: root })
        : [];
      const results = [...pageResults, ...mutationResults];
      const blocked = results.find((result) =>
        result.status === "unresolved"
        || result.status === "not_applied"
        || result.status === "conflict");
      if (blocked) {
        return {
          status: "conflict",
          reason: "unresolved_safe_transaction",
          transactionId: blocked.transactionId,
        };
      }
      const recovered = results.find((result) => result.status === "committed");
      const removed = results.find((result) => result.status === "removed");
      if (removed) return { ...removed, status: "recovered" };
      return recovered
        ? { status: "recovered", transactionId: recovered.transactionId }
        : { status: "none" };
    }
    if (rawIntent.version === 4) return this.recoverRemovalLocked(root, rawIntent);
    if (rawIntent.version === 3) return this.recoverRelocationLocked(root, rawIntent);
    if (rawIntent.version === 2) return this.recoverBundleLocked(root, rawIntent);
    const intent = this.validateIntent(rawIntent);
    const manifest = await this.loadManifest(root);
    const committed = findEntry(manifest, intent.projectId, intent.pageId);
    const committedHash = committed?.generatedHash || null;
    const targetPath = this.resolveTarget(root, intent.targetRelativePath);
    const stagedPath = this.resolveTarget(root, intent.stagedRelativePath);
    const activeHash = await this.hashManagedFile(targetPath);
    const stagedHash = await this.hashManagedFile(stagedPath);

    if (stagedHash !== null && stagedHash !== intent.candidateGeneratedHash) {
      return { status: "conflict", reason: "ambiguous_recovery_state" };
    }

    if (activeHash === intent.candidateGeneratedHash) {
      if (committedHash !== intent.candidateGeneratedHash) {
        if (committedHash !== intent.previousGeneratedHash) {
          return { status: "conflict", reason: "ambiguous_recovery_state" };
        }
        await this.saveManifest(root, withEntry(manifest, intent.nextEntry));
      }
      await this.fs.rm(stagedPath, { force: true });
      await this.fs.rm(intentPath, { force: true });
      return { status: "recovered", generatedHash: intent.candidateGeneratedHash };
    }

    if (activeHash === intent.previousGeneratedHash && committedHash === intent.previousGeneratedHash) {
      await this.fs.rm(stagedPath, { force: true });
      await this.fs.rm(intentPath, { force: true });
      return { status: "not_activated" };
    }

    return { status: "conflict", reason: "ambiguous_recovery_state" };
  }
};
