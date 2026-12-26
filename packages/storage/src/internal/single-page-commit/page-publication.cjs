/*
 * Purpose: Stages and publishes one page with durable intent and checked activation.
 * Used by:
 *   - packages/storage/src/safe-single-page-commit.cjs
 */
"use strict";
const {
  path,
  SAFE_FILESYSTEM_DURABILITY_STATES,
  SAFE_FILESYSTEM_MUTATION_STATES,
  MANIFEST_RELATIVE_PATH,
  PAGE_TRANSACTION_SCHEMA_VERSION,
  QUARANTINE_DIRECTORY,
  PAGE_TRANSACTION_PHASES,
  MUTATION_VALUES,
  DURABILITY_VALUES,
  SafeSinglePageCommitError,
  sha256,
  serializeJson,
  requireSafeComponent,
  requireCanonicalPagePath,
  evidenceFromObservation,
  evidenceMatches,
  validateEntry,
  createPageTransactionRecord,
  nextRecord,
  withEntry,
  findEntry,
  entriesEqual,
} = require("./shared.cjs");

module.exports = {
async commit({ storageRoot, candidate }) {
    const root = await this.metadata.requireStorageRoot(storageRoot);
    const targetRelativePath = requireCanonicalPagePath(candidate.targetRelativePath);
    const priorRecovery = await this.recover({ storageRoot: root });
    const blocking = priorRecovery.find((result) =>
      result.status !== "complete" && result.status !== "committed");
    if (blocking) {
      return Object.freeze({
        status: "conflict",
        reason: "unresolved_safe_transaction",
        transactionId: blocking.transactionId,
      });
    }

    const safeFilesystem = await this.safeFilesystem(root);
    const manifestObservation = await this.metadata.observeManifest(root, safeFilesystem);
    const manifest = manifestObservation?.manifest || { version: 1, pages: [], projects: [] };
    const previous = findEntry(manifest, candidate.projectId, candidate.pageId);
    if (previous && previous.targetRelativePath !== targetRelativePath) {
      throw new SafeSinglePageCommitError(
        "PATH_CHANGE_UNSUPPORTED",
        "Page relocation is outside this capability.",
      );
    }
    if (Array.isArray(previous?.assets) && previous.assets.length > 0) {
      throw new SafeSinglePageCommitError(
        "ASSET_PLAN_REQUIRED",
        "A page with asset participants requires the bundle capability.",
      );
    }
    const pathOwner = manifest.pages.find((entry) =>
      entry.targetRelativePath === targetRelativePath
      && (entry.projectId !== candidate.projectId || entry.pageId !== candidate.pageId));
    if (pathOwner) {
      return Object.freeze({ status: "conflict", reason: "managed_path_collision" });
    }

    const active = await this.metadata.observeFile(root, targetRelativePath, safeFilesystem);
    const expectedHash = previous?.generatedHash || null;
    if ((active?.sha256 || null) !== expectedHash) {
      return Object.freeze({
        status: "conflict",
        reason: "unexpected_local_edit",
        expectedGeneratedHash: expectedHash,
        currentHash: active?.sha256 || null,
      });
    }
    if (previous
      && active.sha256 === candidate.generatedHash
      && entriesEqual(previous.sourceMap, candidate.sourceMap)) {
      return Object.freeze({ status: "unchanged", generatedHash: candidate.generatedHash });
    }

    const ownershipGeneration = previous?.ownershipId || requireSafeComponent(
      this.randomId(),
      "ownership generation",
    );
    const nextEntry = Object.freeze({
      projectId: candidate.projectId,
      pageId: candidate.pageId,
      ownershipId: ownershipGeneration,
      targetRelativePath,
      generatedHash: candidate.generatedHash,
      sourceMap: candidate.sourceMap,
    });
    validateEntry(nextEntry);
    const nextManifest = withEntry(manifest, nextEntry);
    const transactionId = requireSafeComponent(`page-${this.randomId()}`, "transactionId");
    const manifestTransactionId = requireSafeComponent(
      `${transactionId}-manifest`,
      "manifestTransactionId",
    );
    const candidateRelativePath = `${QUARANTINE_DIRECTORY}/${transactionId}-page.md`;
    await this.ensureLayout(root, safeFilesystem, transactionId);
    const staged = await this.metadata.writeExclusiveSynced(
      root,
      candidateRelativePath,
      Buffer.from(candidate.markdown, "utf8"),
      safeFilesystem,
    );
    if (staged.sha256 !== candidate.generatedHash) {
      throw new SafeSinglePageCommitError(
        "STAGED_WRITE_INVALID",
        "The staged page bytes do not match the candidate hash.",
        { transactionId },
      );
    }

    const prepared = createPageTransactionRecord({
      schemaVersion: PAGE_TRANSACTION_SCHEMA_VERSION,
      transactionId,
      recordSequence: 1,
      operation: previous ? "page_replace" : "page_create",
      projectId: candidate.projectId,
      pageId: candidate.pageId,
      ownershipGeneration,
      manifestTransactionId,
      paths: {
        targetRelativePath,
        candidateRelativePath,
        manifestRelativePath: MANIFEST_RELATIVE_PATH,
      },
      expectedPriorEvidence: evidenceFromObservation(active),
      candidateEvidence: evidenceFromObservation(staged),
      expectedPriorManifestEvidence: evidenceFromObservation(manifestObservation),
      nextManifestSha256: sha256(serializeJson(nextManifest)),
      nextEntry,
      phase: PAGE_TRANSACTION_PHASES.PREPARED,
      mutationState: SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED,
      durability: SAFE_FILESYSTEM_DURABILITY_STATES.NOT_ATTEMPTED,
    });
    await this.publishRecord(root, prepared, safeFilesystem);
    await this.checkpoint("after_page_intent_publication", Object.freeze({ transactionId }));

    const targetDirectory = path.posix.dirname(targetRelativePath);
    if (targetDirectory !== ".") {
      await this.metadata.ensureDirectory(root, targetDirectory, safeFilesystem);
    }
    await this.checkpoint("before_page_mutation", Object.freeze({ transactionId }));
    const current = await this.metadata.observeFile(root, targetRelativePath, safeFilesystem);
    if (!evidenceMatches(current, prepared.expectedPriorEvidence)) {
      const notApplied = nextRecord(
        prepared,
        PAGE_TRANSACTION_PHASES.MUTATION_NOT_APPLIED,
        SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED,
        SAFE_FILESYSTEM_DURABILITY_STATES.NOT_ATTEMPTED,
      );
      await this.publishRecord(root, notApplied, safeFilesystem);
      return Object.freeze({
        status: "conflict",
        reason: "unexpected_local_edit",
        expectedGeneratedHash: expectedHash,
        currentHash: current?.sha256 || null,
        transactionId,
      });
    }

    let reported;
    try {
      const result = previous
        ? await safeFilesystem.exchangeEntries(candidateRelativePath, targetRelativePath)
        : await safeFilesystem.publishExclusive(candidateRelativePath, targetRelativePath);
      reported = {
        mutationState: result.mutationState,
        durability: result.durability,
      };
    } catch (error) {
      reported = {
        mutationState: MUTATION_VALUES.has(error?.mutationState)
          ? error.mutationState
          : SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN,
        durability: DURABILITY_VALUES.has(error?.durability)
          ? error.durability
          : SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
      };
    }
    await this.checkpoint("after_page_mutation", Object.freeze({
      transactionId,
      mutationState: reported.mutationState,
    }));

    const classified = await this.classifyPage(prepared, root, safeFilesystem);
    let outcome;
    if (classified === "applied"
      && reported.mutationState !== SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED) {
      outcome = nextRecord(
        prepared,
        PAGE_TRANSACTION_PHASES.MUTATION_APPLIED,
        SAFE_FILESYSTEM_MUTATION_STATES.APPLIED,
        reported.mutationState === SAFE_FILESYSTEM_MUTATION_STATES.APPLIED
          ? reported.durability
          : SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
      );
    } else if (classified === "not_applied"
      && reported.mutationState !== SAFE_FILESYSTEM_MUTATION_STATES.APPLIED) {
      outcome = nextRecord(
        prepared,
        PAGE_TRANSACTION_PHASES.MUTATION_NOT_APPLIED,
        SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED,
        SAFE_FILESYSTEM_DURABILITY_STATES.NOT_ATTEMPTED,
      );
    } else {
      outcome = nextRecord(
        prepared,
        PAGE_TRANSACTION_PHASES.MUTATION_UNKNOWN,
        SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN,
        SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
      );
    }
    await this.publishRecord(root, outcome, safeFilesystem);

    if (outcome.phase === PAGE_TRANSACTION_PHASES.MUTATION_NOT_APPLIED) {
      return Object.freeze({
        status: "conflict",
        reason: "page_mutation_not_applied",
        transactionId,
        mutationState: "not_applied",
      });
    }
    if (outcome.phase === PAGE_TRANSACTION_PHASES.MUTATION_UNKNOWN) {
      return Object.freeze({
        status: "conflict",
        reason: "ambiguous_page_mutation",
        transactionId,
        mutationState: "unknown",
      });
    }
    const result = await this.finalizeManifest(outcome, root, safeFilesystem);
    return Object.freeze({
      ...result,
      ...(reported.mutationState === SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN
        ? { reconciled: true }
        : {}),
    });
  }
};
