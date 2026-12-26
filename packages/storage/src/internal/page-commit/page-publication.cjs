/*
 * Purpose: Stages and publishes one page with durable intent and checked activation.
 * Used by:
 *   - packages/storage/src/safe-page-commit.cjs
 */
"use strict";
const {
  fs,
  path,
  INTENT_FILE,
  SafePageCommitError,
  manifestAssets,
  findEntry,
  withEntry,
} = require("./shared.cjs");

module.exports = {
async commitLocked(root, candidate) {
    const manifest = await this.loadManifest(root);
    const previous = findEntry(manifest, candidate.projectId, candidate.pageId);
    if (previous && previous.targetRelativePath !== candidate.targetRelativePath) {
      throw new SafePageCommitError("PATH_CHANGE_UNSUPPORTED", "Page relocation is outside this capability.");
    }
    if (manifestAssets(previous).length > 0) {
      throw new SafePageCommitError(
        "ASSET_PLAN_REQUIRED",
        "An asset plan is required for a page that owns managed assets.",
      );
    }

    const targetPath = this.resolveTarget(root, candidate.targetRelativePath);
    const currentHash = await this.hashManagedFile(targetPath);
    const expectedHash = previous?.generatedHash || null;
    if (currentHash !== expectedHash) {
      return {
        status: "conflict",
        reason: "unexpected_local_edit",
        expectedGeneratedHash: expectedHash,
        currentHash,
      };
    }
    const nextEntry = Object.freeze({
      projectId: candidate.projectId,
      pageId: candidate.pageId,
      ownershipId: previous?.ownershipId || this.randomId(),
      targetRelativePath: candidate.targetRelativePath,
      generatedHash: candidate.generatedHash,
      sourceMap: candidate.sourceMap,
    });
    if (currentHash === candidate.generatedHash && previous) {
      if (JSON.stringify(previous.sourceMap) === JSON.stringify(candidate.sourceMap)) {
        return { status: "unchanged", generatedHash: candidate.generatedHash };
      }
      await this.saveManifest(root, withEntry(manifest, nextEntry));
      return {
        status: "committed",
        generatedHash: candidate.generatedHash,
        metadataOnly: true,
      };
    }

    const targetDirectory = path.dirname(candidate.targetRelativePath);
    await this.ensureDirectory(root, targetDirectory);
    const stageName = `.${path.basename(candidate.targetRelativePath)}.docnest-stage-${this.randomId()}`;
    const stagedRelativePath = path.join(targetDirectory, stageName);
    const stagedPath = this.resolveTarget(root, stagedRelativePath);
    const intentPath = this.statePath(root, INTENT_FILE);
    let intentWritten = false;
    let stageOwned = false;

    try {
      await this.writeExclusiveFile(stagedPath, candidate.markdown);
      stageOwned = true;
      if (await this.hashManagedFile(stagedPath) !== candidate.generatedHash) {
        throw new SafePageCommitError("STAGED_WRITE_INVALID", "Staged page validation failed.");
      }

      const intent = {
        version: 1,
        projectId: candidate.projectId,
        pageId: candidate.pageId,
        targetRelativePath: candidate.targetRelativePath,
        stagedRelativePath,
        previousGeneratedHash: expectedHash,
        candidateGeneratedHash: candidate.generatedHash,
        nextEntry,
      };
      await this.atomicJsonWrite(intentPath, intent);
      intentWritten = true;

      const activationHash = await this.hashManagedFile(targetPath);
      if (activationHash !== expectedHash) {
        await this.fs.rm(stagedPath, { force: true });
        stageOwned = false;
        await this.fs.rm(intentPath, { force: true });
        intentWritten = false;
        return {
          status: "conflict",
          reason: "unexpected_local_edit",
          expectedGeneratedHash: expectedHash,
          currentHash: activationHash,
        };
      }

      try {
        await this.fs.rename(stagedPath, targetPath);
        stageOwned = false;
      } catch (error) {
        const recovery = await this.recoverLocked(root);
        if (recovery.status === "recovered") {
          return { status: "committed", generatedHash: candidate.generatedHash, recovered: true };
        }
        if (recovery.status === "conflict") return recovery;
        throw new SafePageCommitError("ACTIVATION_FAILED", "The staged page could not be activated.", { cause: error });
      }

      if (await this.hashManagedFile(targetPath) !== candidate.generatedHash) {
        throw new SafePageCommitError("RECOVERY_REQUIRED", "Activated output could not be validated.");
      }

      try {
        await this.saveManifest(root, withEntry(manifest, nextEntry));
      } catch (error) {
        throw new SafePageCommitError(
          "COMMIT_INTERRUPTED",
          "The page was activated but manifest advancement requires recovery.",
          { cause: error },
        );
      }

      let recoveryPending = false;
      try {
        await this.fs.rm(intentPath, { force: true });
      } catch {
        recoveryPending = true;
      }
      return {
        status: "committed",
        generatedHash: candidate.generatedHash,
        ...(recoveryPending ? { recoveryPending: true } : {}),
      };
    } catch (error) {
      if (!intentWritten && stageOwned) await this.fs.rm(stagedPath, { force: true }).catch(() => {});
      throw error;
    }
  }
};
