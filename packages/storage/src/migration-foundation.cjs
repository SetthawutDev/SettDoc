/*
 * Purpose: Models explicit storage migration plans and recovery evidence without authorizing ordinary sync writes.
 * Used by:
 *   - tests/engine/migration-foundation.test.cjs
 *   - tests/helpers/r04b1-restore-demo.cjs
 */
"use strict";

// R04B1 laboratory only. There are intentionally no runtime imports/startup
// hooks. All mutation entry points require an explicitly named temp fixture.
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { validateManifest, snapshotRemovalCandidate } = require("./safe-page-commit.cjs");
const { SafeTransactionMetadataStore, requireStorageRelativePath } = require("./safe-transaction-metadata.cjs");
const DIRECTORY = ".docnest/b1-synthetic";
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const json = (value) => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
function reject(code) { throw Object.assign(new Error(`Migration foundation: ${code}.`), { code }); }

class MigrationFoundation {
  constructor({ committer, safeFilesystemFactory, checkpoint, synthetic = false }) {
    if (synthetic !== true) reject("SYNTHETIC_ONLY");
    this.committer = committer;
    this.store = new SafeTransactionMetadataStore({ safeFilesystemFactory, checkpoint });
  }

  async context(storageRoot) {
    const root = await fs.realpath(storageRoot);
    const temporary = await fs.realpath(os.tmpdir());
    if (path.dirname(root) !== temporary || !path.basename(root).startsWith("docnest-r04b1-")) {
      reject("SYNTHETIC_ONLY");
    }
    if ((await fs.lstat(storageRoot)).isSymbolicLink()) reject("UNSAFE_PATH");
    return { root, safe: await this.store.safeFilesystem(root) };
  }

  async directoryNames(root, relative, safe) {
    const entry = await safe.inspectEntry(relative);
    if (!entry.exists) return [];
    if (entry.type !== "directory") reject("UNSAFE_PATH");
    return (await fs.readdir(this.store.absolutePath(root, relative))).sort(compare);
  }

  async observation(root, relative, safe) {
    return this.store.observeFile(root, relative, safe);
  }

  async manifest(root, safe) {
    const observed = await this.observation(root, ".docnest/manifest.json", safe);
    if (!observed) return null;
    try { return { ...observed, value: validateManifest(JSON.parse(observed.bytes)) }; }
    catch { reject("INVALID_MANIFEST"); }
  }

  async inspect({ storageRoot, projectId }) {
    const { root, safe } = await this.context(storageRoot);
    // No lock acquisition, recovery, layout creation, or broad filesystem scan.
    const names = await this.directoryNames(root, ".docnest", safe);
    const observed = await this.manifest(root, safe);
    const indicators = [];
    const known = new Set(["manifest.json", "page-commit-intent.json", "page-commit.lock",
      "page-transactions", "managed-mutations",
      "sync-run.lock", "transactions", "quarantine", "recovery", "recovered", "archive", "b1-synthetic"]);
    for (const name of names) {
      const inspected = await safe.inspectEntry(`.docnest/${name}`);
      if (!["file", "directory"].includes(inspected.type)) reject("UNSAFE_PATH");
      if (!known.has(name)) indicators.push("unknown_metadata");
      if (["page-commit-intent.json", "page-commit.lock", "sync-run.lock"].includes(name)) {
        // Legacy intents/locks are left entirely to their existing recovery
        // owner. Presence blocks migration, rather than attempting recovery.
        const file = await this.observation(root, `.docnest/${name}`, safe);
        let value;
        try { value = JSON.parse(file.bytes); } catch { reject("INVALID_TRANSACTION"); }
        if (name === "page-commit-intent.json") {
          const validator = { 1: "validateIntent", 2: "validateBundleIntent",
            3: "validateRelocationIntent", 4: "validateRemovalIntent" }[value?.version];
          if (!validator) reject("INVALID_TRANSACTION");
          this.committer[validator](value);
          if (value.projectId !== projectId) reject("PROJECT_CROSSING");
        } else if (!Number.isInteger(value?.pid) || value.pid <= 0) reject("INVALID_TRANSACTION");
        indicators.push(name === "page-commit-intent.json" ? "legacy_transaction" : "writer_lock");
      }
      if (["quarantine", "recovery", "recovered", "archive"].includes(name)) {
        const entry = await safe.inspectEntry(`.docnest/${name}`);
        if (entry.type !== "directory") reject("UNSAFE_PATH");
        indicators.push(`retained_${name}`);
      }
    }
    const transactions = [];
    const readers = [
      ["transactions", async (id) => (await this.store.readTransactionRecords(root, id, safe)).at(-1)],
      ["page-transactions", async (id) => (await this.committer.safeSinglePageCommitter.readRecords(root, id, safe)).at(-1)],
      ["managed-mutations", async (id) => (await this.committer.safeManagedMutationCommitter.readTransaction(root, id, safe)).latestRecord],
    ];
    for (const [kind, reader] of readers) for (const id of await this.directoryNames(root, `.docnest/${kind}`, safe)) {
      // Reuse the exact version/sequence/path validator without reconstruct(),
      // which would create metadata directories as a side effect.
      if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id)) reject("INVALID_TRANSACTION");
      const files = await this.directoryNames(root, `.docnest/${kind}/${id}`, safe);
      const latest = files.some((file) => !file.startsWith(".stage-")) ? await reader(id) : null;
      if (latest && latest.projectId !== projectId) reject("PROJECT_CROSSING");
      transactions.push({ kind, transactionId: id, phase: latest?.phase ?? "incomplete_staging" });
      if (!latest || (latest.phase !== "manifest_advanced"
        && !(kind === "transactions" && latest.phase === "mutation_not_applied"))) {
        indicators.push("incomplete_transaction");
      }
    }
    const pending = await this.pendingLocked(root, safe);
    if (pending.length) indicators.push("pending_cleanup");
    const transition = await this.observation(root, `${DIRECTORY}/transition.json`, safe);
    let stagedTransition = null;
    if (transition) {
      const record = this.transitionRecord(transition.bytes, projectId);
      await this.manifestSnapshot(root, safe, record, false);
      await this.manifestSnapshot(root, safe, record, true);
      if (!observed || ![record.priorHash, record.nextHash].includes(observed.sha256)) reject("EVIDENCE_UNSTABLE");
      stagedTransition = { version: record.version, fromVersion: record.fromVersion, toVersion: record.toVersion,
        active: observed.sha256 === record.priorHash ? "legacy" : "candidate" };
    }
    if (!observed) return { version: null, status: "uninitialized", writeAuthorized: false,
      pages: [], projects: [], transactions, indicators: [...new Set(indicators)].sort(compare) };
    const manifest = observed.value;
    if (manifest.pages.some((page) => page.projectId !== projectId)
      || (manifest.projects || []).some((project) => project.projectId !== projectId)) reject("PROJECT_CROSSING");
    const pages = [];
    for (const entry of [...manifest.pages].sort((a, b) => compare(a.pageId, b.pageId))) {
      if (!entry.ownershipId) reject("UNCERTAIN_OWNERSHIP");
      for (const relative of [entry.targetRelativePath, ...(entry.assets || []).map((a) => a.targetRelativePath)]) {
        requireStorageRelativePath(relative);
        await this.committer.assertSafeExistingPath(root, relative);
        const target = await safe.inspectEntry(relative);
        if (target.exists && target.type !== "file") reject("UNSAFE_PATH");
      }
      const active = await this.committer.entryIsActive(root, entry);
      pages.push({ projectId, pageId: entry.pageId, ownershipId: entry.ownershipId,
        targetRelativePath: entry.targetRelativePath, generatedHash: entry.generatedHash,
        assets: [...(entry.assets || [])].map((a) => ({ ...a })).sort((a, b) => compare(a.targetRelativePath, b.targetRelativePath)),
        legacyConflict: entry.conflict?.state ?? null, active,
        b2RepairEligible: !active, requiresValidatedNotionContent: !active });
    }
    return { version: 1, status: "recognized", writeAuthorized: false, manifestHash: observed.sha256,
      pages, projects: (manifest.projects || []).map((p) => ({ projectId: p.projectId,
        rootPageId: p.rootPageId, lastSuccessfulSyncAt: p.lastSuccessfulSyncAt ?? null,
        lastFullReconciliationAt: p.lastFullReconciliationAt ?? null,
        fullReconciliationGeneration: p.fullReconciliationGeneration ?? 0,
        content: p.content.map((c) => ({ pageId: c.pageId, revision: c.revision })).sort((a, b) => compare(a.pageId, b.pageId)) })),
      transactions, stagedTransition, indicators: [...new Set(indicators)].sort(compare) };
  }

  async exclusive(storageRoot, operation) {
    const { root, safe } = await this.context(storageRoot);
    return this.committer.withSyncRunLock(root, () => this.committer.withProjectLock(root,
      () => operation(root, safe)));
  }

  async put(root, relative, bytes, safe) {
    const existing = await this.observation(root, relative, safe);
    if (existing) {
      if (!existing.bytes.equals(bytes)) reject("METADATA_COLLISION");
      return;
    }
    await this.store.ensureDirectory(root, path.posix.dirname(relative), safe);
    const stage = `${path.posix.dirname(relative)}/.stage-${randomUUID()}`;
    await this.store.writeExclusiveSynced(root, stage, bytes, safe);
    const result = await safe.publishExclusive(stage, relative);
    if (result.mutationState !== "applied" || result.durability === "failed") reject("PUBLICATION_UNCERTAIN");
    await this.store.syncDirectory(root, path.posix.dirname(relative), safe);
    const verified = await this.observation(root, relative, safe);
    if (!verified?.bytes.equals(bytes)) reject("EVIDENCE_UNSTABLE");
  }

  // An intentionally v1 -> v1 metadata-only prototype. No new manifest fields,
  // generated output mutation, registration change, or transaction retirement.
  async stage({ storageRoot, projectId }) {
    const inventory = await this.inspect({ storageRoot, projectId });
    if (inventory.status !== "recognized" || inventory.indicators.some((i) =>
      !["retained_archive", "retained_recovered", "retained_recovery", "retained_quarantine"].includes(i))) reject("NEEDS_RECOVERY");
    return this.exclusive(storageRoot, async (root, safe) => {
      const prior = await this.manifest(root, safe);
      if (prior.sha256 !== inventory.manifestHash) reject("EVIDENCE_UNSTABLE");
      const existing = await this.observation(root, `${DIRECTORY}/transition.json`, safe);
      if (existing) return this.transitionRecord(existing.bytes, projectId);
      const next = structuredClone(prior.value);
      for (const page of next.pages) delete page.conflict;
      validateManifest(next);
      await this.put(root, `${DIRECTORY}/legacy-manifest.json`, prior.bytes, safe);
      const record = { version: 1, projectId, fromVersion: 1, toVersion: 1,
        priorHash: prior.sha256, nextHash: digest(json(next)) };
      await this.put(root, `${DIRECTORY}/candidate-manifest.json`, json(next), safe);
      await this.put(root, `${DIRECTORY}/transition.json`, json(record), safe);
      return record;
    });
  }

  transitionRecord(bytes, projectId) {
    let record;
    try { record = JSON.parse(bytes); } catch { reject("INVALID_TRANSITION"); }
    if (Object.keys(record).sort().join() !== ["version", "projectId", "fromVersion", "toVersion", "priorHash", "nextHash"].sort().join()
      || record.version !== 1 || record.fromVersion !== 1 || record.toVersion !== 1
      || record.projectId !== projectId || !/^[a-f0-9]{64}$/.test(record.priorHash)
      || !/^[a-f0-9]{64}$/.test(record.nextHash)) reject("INVALID_TRANSITION");
    return record;
  }

  // Order journal and manifest changes around the checked mutation so a restart can distinguish
  // intent from completed publication.
  async publish({ storageRoot, projectId, restore = false }) {
    return this.exclusive(storageRoot, async (root, safe) => {
      if (await this.observation(root, ".docnest/page-commit-intent.json", safe)) reject("NEEDS_RECOVERY");
      const inventory = await this.inspect({ storageRoot: root, projectId });
      if (inventory.indicators.includes("unknown_metadata") || inventory.indicators.includes("pending_cleanup")
        || inventory.transactions.some((t) => t.kind !== "transactions" && t.phase !== "manifest_advanced")) {
        reject("NEEDS_RECOVERY");
      }
      const plan = await this.observation(root, `${DIRECTORY}/transition.json`, safe);
      if (!plan) reject("NOT_STAGED");
      const record = this.transitionRecord(plan.bytes, projectId);
      const snapshot = await this.manifestSnapshot(root, safe, record, restore);
      // Existing recovery owns all manifest transaction classification. Never
      // erase or rewrite its history, including ambiguous/unknown records.
      const recovery = await this.store.recover({ storageRoot: root });
      if (recovery.some((r) => r.status === "unresolved")) reject("NEEDS_RECOVERY");
      const active = await this.manifest(root, safe);
      if (active.sha256 === snapshot.sha256) return { status: "already_applied" };
      if (active.sha256 !== (restore ? record.nextHash : record.priorHash)) reject("EVIDENCE_UNSTABLE");
      return this.store.publishManifest({ storageRoot: root, projectId,
        manifest: snapshot.value, manifestBytes: snapshot.bytes });
    });
  }

  async manifestSnapshot(root, safe, record, restore) {
    const observed = await this.observation(root,
      `${DIRECTORY}/${restore ? "legacy" : "candidate"}-manifest.json`, safe);
    if (!observed || observed.sha256 !== (restore ? record.priorHash : record.nextHash)) reject("INVALID_SNAPSHOT");
    try { return { ...observed, value: validateManifest(JSON.parse(observed.bytes)) }; }
    catch { reject("INVALID_SNAPSHOT"); }
  }

  async pendingLocked(root, safe) {
    const pending = [];
    for (const name of await this.directoryNames(root, `${DIRECTORY}/cleanup`, safe)) {
      if (/^\.stage-[a-f0-9-]+$/.test(name)) {
        await this.observation(root, `${DIRECTORY}/cleanup/${name}`, safe);
        continue;
      }
      if (!/^[a-f0-9]{64}\.json$/.test(name)) reject("INVALID_CLEANUP");
      const observation = await this.observation(root, `${DIRECTORY}/cleanup/${name}`, safe);
      let candidate;
      try { candidate = snapshotRemovalCandidate(JSON.parse(observation.bytes)); }
      catch { reject("INVALID_CLEANUP"); }
      if (`${digest(json(candidate))}.json` !== name) reject("INVALID_CLEANUP");
      const done = await this.observation(root, `${DIRECTORY}/completed/${name}`, safe);
      if (done && !done.bytes.equals(json({ version: 1, candidateHash: name.slice(0, -5) }))) reject("INVALID_CLEANUP");
      if (!done) pending.push(candidate);
    }
    return pending;
  }

  async proposeCleanup({ storageRoot, candidate }) {
    const proposed = snapshotRemovalCandidate(candidate);
    return this.exclusive(storageRoot, async (root, safe) => {
      const manifest = (await this.manifest(root, safe))?.value;
      const entry = manifest?.pages.find((p) => p.projectId === proposed.projectId && p.pageId === proposed.pageId);
      if (!manifest || !this.committer.removalAuthorityMatches(manifest, proposed)
        || !this.committer.removalEntryMatches(entry, proposed)) reject("STALE_CLEANUP");
      const bytes = json(proposed);
      await this.put(root, `${DIRECTORY}/cleanup/${digest(bytes)}.json`, bytes, safe);
    });
  }

  async pending({ storageRoot }) {
    const { root, safe } = await this.context(storageRoot);
    return this.pendingLocked(root, safe);
  }

  async cleanupStatus(input) {
    const pending = await this.pending(input);
    return { status: pending.length ? "attention" : "clear", pendingCount: pending.length };
  }

  // Callbacks simulate archive/retirement, never call production removal here.
  // They must expose a durable *completed retirement* receipt keyed by
  // candidateHash, and resume an already copied archive without copying twice.
  // An archive-copy receipt alone cannot acknowledge unfinished retirement.
  async retryCleanup({ storageRoot, receipts }) {
    return this.exclusive(storageRoot, async (root, safe) => {
      for (const candidate of await this.pendingLocked(root, safe)) {
        const candidateHash = digest(json(candidate));
        const manifest = (await this.manifest(root, safe))?.value;
        if (!manifest || !this.committer.removalAuthorityMatches(manifest, candidate)) reject("STALE_CLEANUP");
        const entry = manifest.pages.find((p) => p.projectId === candidate.projectId && p.pageId === candidate.pageId);
        // A receipt is accepted only after current full-authority checks, and
        // absence of the old entry (or its exact ownership match).
        if (entry && !this.committer.removalEntryMatches(entry, candidate)) reject("STALE_CLEANUP");
        if (!await receipts.has(candidateHash)) {
          if (!entry) reject("UNCERTAIN_OWNERSHIP");
          for (const relative of [entry.targetRelativePath, ...(entry.assets || []).map((a) => a.targetRelativePath)]) {
            await this.committer.assertSafeExistingPath(root, relative);
          }
          await receipts.apply(candidateHash, candidate);
        }
        if (!await receipts.has(candidateHash)) reject("MISSING_RECEIPT");
        const after = (await this.manifest(root, safe))?.value;
        if (!after || !this.committer.removalAuthorityMatches(after, candidate)
          || after.pages.some((p) => p.projectId === candidate.projectId && p.pageId === candidate.pageId)) {
          reject("RETIREMENT_INCOMPLETE");
        }
        await this.put(root, `${DIRECTORY}/completed/${candidateHash}.json`,
          json({ version: 1, candidateHash }), safe);
      }
    });
  }
}

module.exports = { MigrationFoundation };
