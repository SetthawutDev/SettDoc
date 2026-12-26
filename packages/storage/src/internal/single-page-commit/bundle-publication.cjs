/*
 * Purpose: Stages and publishes page/attachment bundles while preserving checked ownership and collision rules.
 * Used by:
 *   - packages/storage/src/safe-single-page-commit.cjs
 */
"use strict";
const {
  path,
  SAFE_FILESYSTEM_DURABILITY_STATES,
  SAFE_FILESYSTEM_MUTATION_STATES,
  QUARANTINE_DIRECTORY,
  PAGE_TRANSACTION_PHASES,
  SafeSinglePageCommitError,
  sha256,
  serializeJson,
  requireSafeComponent,
  requireCanonicalPagePath,
  evidenceFromObservation,
  validateEntry,
  canonicalPathKey,
  createBundleTransactionRecord,
  withEntry,
  findEntry,
  entriesEqual,
  buildBundleAssets,
  validateBundlePaths,
} = require("./shared.cjs");

module.exports = {
async discardAuthoritativeCaptures(record, root, safeFilesystem) {
    if (record.operation !== "authoritative_bundle") return;
    for (const participant of record.participants) {
      if (participant.expectedPriorEvidence) {
        await this.metadata.discardCommittedCapture(root, participant.candidateRelativePath,
          participant.expectedPriorEvidence, safeFilesystem);
      }
    }
  },

async commitBundle(input) {
    const root = await this.metadata.requireStorageRoot(input.storageRoot);
    validateBundlePaths(input.bundle);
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

    return this.commitBundleAfterRecovery(input);
  },

// Internal write path: SafePageCommitter holds the project lock and has
  // already completed recovery. Direct callers use commitBundle().
  async commitBundleAfterRecovery({ storageRoot, bundle, conflictDecision = null, ownershipEvidence = null }) {
    const root = await this.metadata.requireStorageRoot(storageRoot);
    const page = bundle.page;
    const plan = bundle.plan;
    const candidatesByReference = bundle.candidatesByReference;
    const pageRelativePath = validateBundlePaths(bundle);

    const safeFilesystem = await this.safeFilesystem(root);
    const manifestObservation = await this.metadata.observeManifest(root, safeFilesystem);
    const manifest = manifestObservation?.manifest || { version: 1, pages: [], projects: [] };
    const previous = findEntry(manifest, page.projectId, page.pageId);
    if (ownershipEvidence && (!previous?.ownershipId || previous.conflict
      || JSON.stringify(previous) !== JSON.stringify(ownershipEvidence.entry))) {
      return Object.freeze({ status: "conflict", reason: "stale_evidence" });
    }
    if (previous && previous.targetRelativePath !== pageRelativePath) {
      throw new SafeSinglePageCommitError(
        "PATH_CHANGE_UNSUPPORTED",
        "Page relocation is outside this capability.",
      );
    }
    if (conflictDecision) {
      if (conflictDecision.projectId !== page.projectId
        || conflictDecision.pageId !== page.pageId
        || !previous
        || previous.ownershipId !== conflictDecision.conflict?.ownershipId
        || previous.generatedHash !== conflictDecision.conflict?.generatedHash
        || JSON.stringify(previous.conflict) !== JSON.stringify(conflictDecision.conflict)) {
        return Object.freeze({ status: "stale_conflict", projectId: page.projectId, pageId: page.pageId });
      }
    }

    const targetKeys = new Set([canonicalPathKey(pageRelativePath)]);
    for (const planned of plan.assets) {
      const key = canonicalPathKey(planned.targetRelativePath);
      if (targetKeys.has(key)) {
        throw new SafeSinglePageCommitError(
          "INVALID_ASSET_PLAN",
          "The bundle contains colliding managed paths.",
        );
      }
      targetKeys.add(key);
    }
    const otherManaged = new Set();
    for (const entry of manifest.pages) {
      if (entry.projectId === page.projectId && entry.pageId === page.pageId) continue;
      otherManaged.add(canonicalPathKey(entry.targetRelativePath));
      for (const asset of entry.assets || []) {
        otherManaged.add(canonicalPathKey(asset.targetRelativePath));
      }
    }
    if ([...targetKeys].some((key) => otherManaged.has(key))) {
      return Object.freeze({ status: "conflict", reason: "managed_path_collision" });
    }

    const pageObservation = await this.metadata.observeFile(root, pageRelativePath, safeFilesystem);
    const sameOwnedObject = (relative, observation) => {
      const known = ownershipEvidence?.files?.[relative];
      return known && observation && known.device === observation.identity.device
        && known.inode === observation.identity.inode;
    };
    if (ownershipEvidence && !sameOwnedObject(pageRelativePath, pageObservation)) {
      return Object.freeze({ status: "conflict", reason: "ownership_changed" });
    }
    const expectedPageHash = ownershipEvidence ? pageObservation.sha256 : conflictDecision
      ? previous.conflict.observedLocalHash
      : previous?.generatedHash || null;
    if ((pageObservation?.sha256 || null) !== expectedPageHash) {
      return Object.freeze({
        status: conflictDecision ? "conflict_changed" : "conflict",
        reason: "unexpected_local_edit",
        fileKind: "page",
        expectedGeneratedHash: expectedPageHash,
        currentHash: pageObservation?.sha256 || null,
      });
    }

    const previousAssets = previous?.assets || [];
    const conflictAssetsByPath = conflictDecision
      ? new Map(previous.conflict.observedAssets.map((asset) => [
        canonicalPathKey(asset.targetRelativePath),
        asset.observedLocalHash,
      ]))
      : null;
    const requiredHashes = new Map();
    const observationsByPath = new Map([[canonicalPathKey(pageRelativePath), pageObservation]]);
    const changed = [];
    for (const planned of plan.assets) {
      const targetRelativePath = requireCanonicalPagePath(planned.targetRelativePath);
      const key = canonicalPathKey(targetRelativePath);
      const prior = previousAssets.find((asset) =>
        canonicalPathKey(asset.targetRelativePath) === key) || null;
      const observed = await this.metadata.observeFile(root, targetRelativePath, safeFilesystem);
      if (ownershipEvidence && prior && !sameOwnedObject(targetRelativePath, observed)) {
        return Object.freeze({ status: "conflict", reason: "ownership_changed" });
      }
      const expectedHash = ownershipEvidence && prior ? observed.sha256 : conflictDecision && prior
        ? conflictAssetsByPath.get(key)
        : prior?.contentHash || null;
      if ((observed?.sha256 || null) !== expectedHash) {
        return Object.freeze({
          status: conflictDecision ? "conflict_changed" : "conflict",
          reason: prior ? "unexpected_local_edit" : "unmanaged_target_collision",
          fileKind: "asset",
          assetReferenceId: planned.referenceId,
          expectedContentHash: expectedHash,
          currentHash: observed?.sha256 || null,
        });
      }
      observationsByPath.set(key, observed);
      const candidate = candidatesByReference.get(planned.referenceId) || null;
      if (!candidate) {
        const reusable = prior
          && prior.referenceId === planned.referenceId
          && prior.sourceBlockId === planned.sourceBlockId
          && canonicalPathKey(prior.targetRelativePath) === key
          && observed?.sha256 === prior.contentHash;
        if (!reusable) {
          throw new SafeSinglePageCommitError(
            "MISSING_ASSET_CANDIDATE",
            "A required asset has no candidate or valid committed output.",
          );
        }
        requiredHashes.set(planned.referenceId, prior.contentHash);
      } else {
        requiredHashes.set(planned.referenceId, candidate.contentHash);
        if (observed?.sha256 !== candidate.contentHash) {
          changed.push({
            kind: "asset",
            referenceId: planned.referenceId,
            targetRelativePath,
            expectedPriorObservation: observed,
            content: candidate.bytes,
            expectedHash: candidate.contentHash,
          });
        }
      }
    }
    const plannedKeys = new Set(plan.assets.map((asset) =>
      canonicalPathKey(asset.targetRelativePath)));
    for (const asset of previousAssets) {
      const key = canonicalPathKey(asset.targetRelativePath);
      if (plannedKeys.has(key)) continue;
      const observed = await this.metadata.observeFile(
        root,
        requireCanonicalPagePath(asset.targetRelativePath),
        safeFilesystem,
      );
      if (ownershipEvidence && !sameOwnedObject(asset.targetRelativePath, observed)) {
        return Object.freeze({ status: "conflict", reason: "ownership_changed" });
      }
      const expectedHash = ownershipEvidence ? observed.sha256 : conflictDecision
        ? conflictAssetsByPath.get(key)
        : asset.contentHash;
      if (observed?.sha256 !== expectedHash) {
        return Object.freeze({
          status: conflictDecision ? "conflict_changed" : "conflict",
          reason: "unexpected_local_edit",
          fileKind: "asset",
          assetReferenceId: asset.referenceId,
          expectedContentHash: expectedHash,
          currentHash: observed?.sha256 || null,
        });
      }
      observationsByPath.set(key, observed);
    }
    if (pageObservation?.sha256 !== page.generatedHash) {
      changed.push({
        kind: "page",
        referenceId: null,
        targetRelativePath: pageRelativePath,
        expectedPriorObservation: pageObservation,
        content: Buffer.from(page.markdown, "utf8"),
        expectedHash: page.generatedHash,
      });
    }

    const ownershipGeneration = previous?.ownershipId || requireSafeComponent(
      this.randomId(),
      "ownership generation",
    );
    const nextEntry = Object.freeze({
      projectId: page.projectId,
      pageId: page.pageId,
      ownershipId: ownershipGeneration,
      targetRelativePath: pageRelativePath,
      generatedHash: page.generatedHash,
      sourceMap: page.sourceMap,
      assets: buildBundleAssets(previous, plan, requiredHashes),
    });
    validateEntry(nextEntry, { allowAssets: true });
    if (changed.length === 0 && entriesEqual(previous, nextEntry)) {
      return Object.freeze({ status: "unchanged", generatedHash: page.generatedHash });
    }

    const nextManifest = withEntry(manifest, nextEntry);
    const transactionId = requireSafeComponent(`bundle-${this.randomId()}`, "transactionId");
    const manifestTransactionId = requireSafeComponent(
      `${transactionId}-manifest`,
      "manifestTransactionId",
    );
    await this.ensureLayout(root, safeFilesystem, transactionId);
    const participants = [];
    for (let index = 0; index < changed.length; index += 1) {
      const item = changed[index];
      const targetDirectory = path.posix.dirname(item.targetRelativePath);
      if (targetDirectory !== ".") {
        await this.metadata.ensureDirectory(root, targetDirectory, safeFilesystem);
      }
      const suffix = item.kind === "page" ? "page.md" : "asset.bin";
      const candidateRelativePath = `${QUARANTINE_DIRECTORY}/${transactionId}-${String(index)
        .padStart(4, "0")}-${suffix}`;
      const staged = await this.metadata.writeExclusiveSynced(
        root,
        candidateRelativePath,
        item.content,
        safeFilesystem,
      );
      if (staged.sha256 !== item.expectedHash) {
        throw new SafeSinglePageCommitError(
          "STAGED_WRITE_INVALID",
          "A staged bundle participant does not match its candidate hash.",
          { transactionId },
        );
      }
      participants.push(Object.freeze({
        kind: item.kind,
        referenceId: item.referenceId,
        targetRelativePath: item.targetRelativePath,
        candidateRelativePath,
        expectedPriorEvidence: evidenceFromObservation(item.expectedPriorObservation),
        candidateEvidence: evidenceFromObservation(staged),
      }));
    }
    const participantByPath = new Map(participants.map((participant) => [
      canonicalPathKey(participant.targetRelativePath),
      participant,
    ]));
    const proofs = [
      { kind: "page", referenceId: null, targetRelativePath: pageRelativePath },
      ...nextEntry.assets.map((asset) => ({
        kind: "asset",
        referenceId: asset.referenceId,
        targetRelativePath: asset.targetRelativePath,
      })),
    ].map((proof) => {
      const key = canonicalPathKey(proof.targetRelativePath);
      const participant = participantByPath.get(key);
      const expectedEvidence = participant
        ? participant.candidateEvidence
        : evidenceFromObservation(observationsByPath.get(key));
      if (!expectedEvidence) {
        throw new SafeSinglePageCommitError(
          "BUNDLE_PROOF_MISSING",
          "The complete intended bundle state could not be proven.",
          { transactionId },
        );
      }
      return Object.freeze({ ...proof, expectedEvidence });
    });
    const prepared = createBundleTransactionRecord({
      schemaVersion: 2,
      transactionId,
      recordSequence: 1,
      operation: ownershipEvidence ? "authoritative_bundle" : "page_asset_bundle",
      projectId: page.projectId,
      pageId: page.pageId,
      ownershipGeneration,
      manifestTransactionId,
      participants,
      proofs,
      expectedPriorManifestEvidence: evidenceFromObservation(manifestObservation),
      nextManifestSha256: sha256(serializeJson(nextManifest)),
      nextEntry,
      completedRelativePaths: [],
      activeParticipantIndex: null,
      phase: PAGE_TRANSACTION_PHASES.PREPARED,
      mutationState: SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED,
      durability: SAFE_FILESYSTEM_DURABILITY_STATES.NOT_ATTEMPTED,
    });
    await this.publishRecord(root, prepared, safeFilesystem);
    await this.checkpoint("after_bundle_intent_publication", Object.freeze({ transactionId }));
    return this.continueBundle(prepared, root, safeFilesystem);
  }
};
