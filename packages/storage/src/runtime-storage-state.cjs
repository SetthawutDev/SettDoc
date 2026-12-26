/*
 * Purpose: Reconstructs ownership and pending cleanup from manifests and journals; migration remains explicit.
 * Used by:
 *   - packages/storage/src/sync-project-storage.cjs
 *   - tests/engine/runtime-storage-integration.test.cjs
 *   - tests/helpers/r04b2-restore-demo.cjs
 */
"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { validateManifest, snapshotRemovalCandidate } = require("./safe-page-commit.cjs");
const { SafeTransactionMetadataStore, requireStorageRelativePath } = require("./safe-transaction-metadata.cjs");
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const bytes = (value) => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function fail(code) { throw Object.assign(new Error(`Storage policy: ${code}.`), { code }); }
function exact(value, names) {
  return value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).sort().join() === [...names].sort().join();
}
function sameObject(a, b) { return a && b && a.device === b.device && a.inode === b.inode; }

// Runtime evidence only. This module never imports the B1 synthetic laboratory,
// contacts Notion, scans document directories, or activates migration on load.
class RuntimeStorageState {
  constructor(committer, options = {}) {
    this.committer = committer;
    this.metadata = new SafeTransactionMetadataStore({ safeFilesystemFactory: committer.safeSinglePageCommitter.safeFilesystemFactory,
      ...(options.checkpoint ? { checkpoint: options.checkpoint } : {}) });
    this.checkpoint = options.checkpoint || (async () => {});
  }

  async context(storageRoot) {
    if ((await fs.lstat(storageRoot)).isSymbolicLink()) fail("UNSAFE_PATH");
    const root = await this.metadata.requireStorageRoot(storageRoot);
    return { root, safe: await this.metadata.safeFilesystem(root) };
  }

  async names(root, relative, safe) {
    const entry = await safe.inspectEntry(relative);
    if (!entry.exists) return [];
    if (entry.type !== "directory") fail("UNSAFE_PATH");
    return (await fs.readdir(this.metadata.absolutePath(root, relative))).sort();
  }

  async histories(root, safe) {
    const records = [];
    for (const id of await this.names(root, ".docnest/transactions", safe)) {
      const transaction = await this.metadata.readTransactionRecords(root, id, safe);
      if (transaction.at(-1)?.durability === "failed") fail("DURABILITY_FAILED");
    }
    const readers = [
      ["page-transactions", async (id) => (await this.committer.safeSinglePageCommitter.readRecords(root, id, safe)).at(-1)],
      ["managed-mutations", async (id) => (await this.committer.safeManagedMutationCommitter.readTransaction(root, id, safe)).latestRecord],
    ];
    for (const [kind, reader] of readers) for (const id of await this.names(root, `.docnest/${kind}`, safe)) {
      if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id)) fail("INVALID_TRANSACTION");
      const names = await this.names(root, `.docnest/${kind}/${id}`, safe);
      if (names.length === 0 || names.every((name) => name.startsWith(".stage-"))) fail("RECOVERY_REQUIRED");
      const record = await reader(id);
      if (record.durability === "failed") fail("DURABILITY_FAILED");
      records.push(record);
    }
    return records;
  }

  async ownership(root, entry, records, safe, allowLegacyBootstrap = false) {
    if (!entry.ownershipId) fail("UNCERTAIN_OWNERSHIP");
    const files = {};
    for (const [relative, committedHash] of [[entry.targetRelativePath, entry.generatedHash],
      ...(entry.assets || []).map((asset) => [asset.targetRelativePath, asset.contentHash])]) {
      requireStorageRelativePath(relative);
      const observed = await this.metadata.observeFile(root, relative, safe);
      if (!observed) fail("OWNERSHIP_CHANGED");
      const known = [];
      // Explicitly approved hash-matching legacy imports have no old native
      // inode journal. Their verified migration snapshot supplies the identity;
      // this is never manufactured by ordinary load/startup.
      for (const id of await this.names(root, ".docnest/policy-migrations", safe)) {
        if (!/^[a-f0-9]{64}$/.test(id)) fail("INVALID_MIGRATION");
        const prefix = `.docnest/policy-migrations/${id}`;
        const intent = await this.metadata.observeFile(root, `${prefix}/intent.json`, safe);
        if (!intent) continue;
        const record = this.migrationRecord(JSON.parse(intent.bytes), entry.projectId, id);
        const candidate = await this.metadata.observeFile(root, `${prefix}/candidate.json`, safe);
        const legacy = await this.metadata.observeFile(root, `${prefix}/legacy.json`, safe);
        if (!candidate || !legacy || candidate.sha256 !== record.candidateHash || legacy.sha256 !== record.priorHash) fail("INVALID_SNAPSHOT");
        const value = validateManifest(JSON.parse(candidate.bytes));
        const original = value.pages.find((p) => p.pageId === entry.pageId && p.projectId === entry.projectId);
        if (original?.ownershipId === entry.ownershipId && original.targetRelativePath === entry.targetRelativePath
          && original.generatedHash === entry.generatedHash && record.files[relative]) known.push(record.files[relative]);
      }
      for (const record of records) {
        if (record.phase !== "manifest_advanced" || record.projectId !== entry.projectId
          || record.pageId !== entry.pageId || record.ownershipGeneration !== entry.ownershipId) continue;
        if (record.schemaVersion === 2) {
          for (const proof of record.proofs) if (proof.targetRelativePath === relative
            && proof.expectedEvidence.sha256 === committedHash) known.push(proof.expectedEvidence.identity);
        } else if (record.operation === "relocation") {
          for (const participant of record.participants) if (participant.destinationRelativePath === relative
            && record.nextEntry?.ownershipId === entry.ownershipId) known.push(participant.expectedSourceEvidence.identity);
        } else if (record.paths?.targetRelativePath === relative && record.candidateEvidence.sha256 === committedHash) {
          known.push(record.candidateEvidence.identity);
        }
      }
      if (!known.some((identity) => sameObject(identity, observed.identity))
        && !(allowLegacyBootstrap && known.length === 0 && observed.sha256 === committedHash)) fail("OWNERSHIP_CHANGED");
      files[relative] = { ...observed.identity };
    }
    return { entry: structuredClone(entry), files };
  }

  async migrationPlan({ storageRoot, projectId, locked = false }) {
    const { root, safe } = await this.context(storageRoot);
    const known = new Set(["manifest.json", "transactions", "page-transactions", "managed-mutations",
      "quarantine", "recovery", "recovered", "archive", "pending-cleanup", "policy-migrations",
      "page-commit-intent.json", "page-commit.lock", "sync-run.lock"]);
    for (const name of await this.names(root, ".docnest", safe)) {
      if (!known.has(name)) fail("UNSUPPORTED_METADATA");
      const entry = await safe.inspectEntry(`.docnest/${name}`);
      if (!["file", "directory"].includes(entry.type)) fail("UNSAFE_PATH");
      if (!locked && ["page-commit.lock", "sync-run.lock"].includes(name)) fail("ACTIVE_WRITER");
    }
    const manifest = await this.metadata.observeManifest(root, safe);
    if (!manifest || manifest.manifest.pages.some((p) => p.projectId !== projectId)
      || (manifest.manifest.projects || []).some((p) => p.projectId !== projectId)) fail("INVALID_MANIFEST");
    const legacyIntent = await this.metadata.observeFile(root, ".docnest/page-commit-intent.json", safe);
    if (legacyIntent) fail("RECOVERY_REQUIRED");
    const records = await this.histories(root, safe);
    if (records.some((r) => r.phase !== "manifest_advanced")) fail("RECOVERY_REQUIRED");
    if ((await this.pending(root, projectId, safe)).length) fail("RECOVERY_REQUIRED");
    for (const id of await this.names(root, ".docnest/transactions", safe)) {
      const record = (await this.metadata.readTransactionRecords(root, id, safe)).at(-1);
      if (!record || !["manifest_advanced", "mutation_not_applied"].includes(record.phase)) fail("RECOVERY_REQUIRED");
    }
    const files = {};
    for (const entry of manifest.manifest.pages) Object.assign(files,
      (await this.ownership(root, entry, records, safe, true)).files);
    const status = await fs.stat(root, { bigint: true });
    return { version: 1, projectId, manifestHash: manifest.sha256, files,
      storageIdentity: { device: String(status.dev), inode: String(status.ino) } };
  }

  migrationRecord(record, projectId, priorHash) {
    if (!exact(record, ["version", "projectId", "priorHash", "candidateHash", "files"])
      || record.version !== 1 || record.projectId !== projectId || record.priorHash !== priorHash
      || !/^[a-f0-9]{64}$/.test(record.candidateHash) || !record.files || typeof record.files !== "object" || Array.isArray(record.files)) fail("INVALID_MIGRATION");
    for (const [relative, identity] of Object.entries(record.files)) {
      requireStorageRelativePath(relative);
      if (!exact(identity, ["type", "device", "inode", "size"]) || identity.type !== "file"
        || !["device", "inode", "size"].every((key) => /^\d+$/.test(identity[key]))) fail("INVALID_MIGRATION");
    }
    return record;
  }

  // An explicit adapter invoked by an operator/test only. Approval binds to an
  // inspected project and exact manifest hash; there is no startup caller.
  async migrate({ storageRoot, projectId, approval, restore = false }) {
    if (!approval || approval.projectId !== projectId || !/^[a-f0-9]{64}$/.test(approval.manifestHash)) fail("MIGRATION_APPROVAL_REQUIRED");
    const context = await this.context(storageRoot);
    const identity = await fs.stat(context.root, { bigint: true });
    if (approval.storageIdentity?.device !== String(identity.dev) || approval.storageIdentity?.inode !== String(identity.ino)) fail("MIGRATION_APPROVAL_REQUIRED");
    return this.committer.withSyncRunLock(storageRoot, (root) => this.committer.withProjectLock(root, async () => {
      const safe = await this.metadata.safeFilesystem(root);
      const directory = `.docnest/policy-migrations/${approval.manifestHash}`;
      let intent = await this.metadata.observeFile(root, `${directory}/intent.json`, safe);
      if (!intent) {
        if (restore) fail("MIGRATION_NOT_STAGED");
        const plan = await this.migrationPlan({ storageRoot: root, projectId, locked: true });
        if (plan.manifestHash !== approval.manifestHash) fail("STALE_EVIDENCE");
        const prior = await this.metadata.observeManifest(root, safe);
        const candidate = structuredClone(prior.manifest);
        for (const page of candidate.pages) if (page.projectId === projectId) delete page.conflict;
        validateManifest(candidate);
        const record = { version: 1, projectId, priorHash: prior.sha256, candidateHash: hash(bytes(candidate)), files: plan.files };
        await this.metadata.publishImmutable(root, `${directory}/legacy.json`, prior.bytes, safe);
        await this.metadata.publishImmutable(root, `${directory}/candidate.json`, bytes(candidate), safe);
        intent = await this.metadata.publishImmutable(root, `${directory}/intent.json`, bytes(record), safe);
        await this.checkpoint("after_policy_snapshot", { projectId });
      }
      let record;
      try { record = JSON.parse(intent.bytes); } catch { fail("INVALID_MIGRATION"); }
      this.migrationRecord(record, projectId, approval.manifestHash);
      const legacy = await this.metadata.observeFile(root, `${directory}/legacy.json`, safe);
      const candidate = await this.metadata.observeFile(root, `${directory}/candidate.json`, safe);
      if (!legacy || !candidate || legacy.sha256 !== record.priorHash || candidate.sha256 !== record.candidateHash) fail("INVALID_SNAPSHOT");
      const recovery = await this.metadata.recover({ storageRoot: root });
      if (recovery.some((r) => r.status === "unresolved")) fail("RECOVERY_REQUIRED");
      const active = await this.metadata.observeManifest(root, safe);
      const target = restore ? legacy : candidate;
      if ((await this.histories(root, safe)).some((r) => r.phase !== "manifest_advanced")) fail("RECOVERY_REQUIRED");
      if (active?.sha256 === target.sha256) return { status: "already_applied" };
      if (active?.sha256 !== (restore ? record.candidateHash : record.priorHash)) fail("STALE_EVIDENCE");
      const result = await this.metadata.publishManifest({ storageRoot: root, projectId, manifest: JSON.parse(target.bytes), manifestBytes: target.bytes });
      return result.durability === "failed" ? { ...result, status: "unresolved" } : result;
    }));
  }

  // Reject incomplete or inconsistent input at this boundary, before later operations can mistake
  // it for trusted evidence.
  validateIntent(value) {
    if (!exact(value, ["version", "projectId", "rootPageId", "generation", "completedAt", "candidates"])
      || value.version !== 1 || !Array.isArray(value.candidates)
      || typeof value.projectId !== "string" || !value.projectId || typeof value.rootPageId !== "string" || !value.rootPageId
      || !Number.isInteger(value.generation) || value.generation <= 0 || typeof value.completedAt !== "string" || !value.completedAt) fail("INVALID_CLEANUP");
    const candidates = value.candidates.map(snapshotRemovalCandidate);
    if (new Set(candidates.map((c) => c.pageId)).size !== candidates.length) fail("INVALID_CLEANUP");
    for (const c of candidates) if (c.projectId !== value.projectId || c.evidence.rootPageId !== value.rootPageId
      || c.evidence.generation !== value.generation || c.evidence.completedAt !== value.completedAt) fail("INVALID_CLEANUP");
    return { ...value, candidates };
  }

  async persistCleanup(root, project, candidates, safe) {
    const intent = this.validateIntent({ version: 1, projectId: project.projectId, rootPageId: project.rootPageId,
      generation: project.fullReconciliationGeneration, completedAt: project.lastFullReconciliationAt, candidates });
    const data = bytes(intent);
    await this.metadata.publishImmutable(root, `.docnest/pending-cleanup/${hash(data)}.json`, data, safe);
    await this.checkpoint("after_cleanup_intent_before_full_marker", { projectId: project.projectId });
  }

  async intents(root, safe) {
    const intents = [];
    for (const name of await this.names(root, ".docnest/pending-cleanup", safe)) {
      if (/^\.stage-[A-Za-z0-9_-]+$/.test(name)) continue;
      if (!/^[a-f0-9]{64}\.json$/.test(name)) fail("INVALID_CLEANUP");
      const observed = await this.metadata.observeFile(root, `.docnest/pending-cleanup/${name}`, safe);
      let value;
      try { value = this.validateIntent(JSON.parse(observed.bytes)); } catch { fail("INVALID_CLEANUP"); }
      if (`${hash(bytes(value))}.json` !== name) fail("INVALID_CLEANUP");
      intents.push(value);
    }
    return intents;
  }

  async pending(root, projectId, safe) {
    const intents = (await this.intents(root, safe)).filter((i) => i.projectId === projectId);
    if (!intents.some((intent) => intent.candidates.length > 0)) return [];
    const observed = await this.metadata.observeManifest(root, safe);
    if (!observed) fail("INVALID_MANIFEST");
    const manifest = observed.manifest;
    const records = await this.histories(root, safe);
    const project = (manifest.projects || []).find((p) => p.projectId === projectId);
    const pending = [];
    const completedRetirement = async (candidate) => {
      const entry = manifest.pages.find((p) => p.projectId === projectId && p.pageId === candidate.pageId);
      let completed = false;
      for (const record of records) {
        if (record.operation !== "authoritative_removal" || record.phase !== "manifest_advanced"
          || record.projectId !== projectId || record.pageId !== candidate.pageId
          || !this.committer.removalEntryMatches(record.previousEntry, candidate)
          || !same(record.authority, { rootPageId: candidate.evidence.rootPageId,
            completedAt: candidate.evidence.completedAt, generation: candidate.evidence.generation })) continue;
        const transaction = await this.metadata.readTransactionRecords(root, record.manifestTransactionId, safe);
        if (transaction.at(-1)?.phase !== "manifest_advanced" || transaction.at(-1).candidateEvidence.sha256 !== record.nextManifestSha256) fail("INVALID_CLEANUP");
        for (const participant of record.participants) {
          if (!participant.destinationRelativePath.startsWith(".docnest/archive/")) fail("INVALID_CLEANUP");
          const archive = await this.metadata.observeFile(root, participant.destinationRelativePath, safe);
          if (!archive || archive.sha256 !== participant.expectedSourceEvidence.sha256
            || !same(archive.identity, participant.expectedSourceEvidence.identity)) fail("ARCHIVE_EVIDENCE_CHANGED");
        }
        completed = !entry && !(project?.content || []).some((p) => p.pageId === candidate.pageId);
      }
      return completed;
    };
    for (const intent of intents) for (const candidate of intent.candidates) {
      const entry = manifest.pages.find((p) => p.projectId === projectId && p.pageId === candidate.pageId);
      if (await completedRetirement(candidate)) continue;
      // A new complete Full can explicitly supersede old intent: positive
      // presence preserves the file; renewed absence must have a newly durable
      // candidate with current authority and exactly matching ownership.
      const currentFull = project?.lastHierarchyDiscovery?.complete === true
        && project.lastHierarchyDiscovery.completedAt === project.lastFullReconciliationAt
        && project.rootPageId === candidate.evidence.rootPageId;
      const newer = currentFull && (project.fullReconciliationGeneration > candidate.evidence.generation
        || (project.fullReconciliationGeneration === candidate.evidence.generation
          && project.lastFullReconciliationAt !== candidate.evidence.completedAt));
      if (newer && project.authoritativeHierarchy.some((p) => p.pageId === candidate.pageId) && entry) continue;
      let superseded = false;
      if (newer) for (const replacement of intents.filter((i) => i.generation === project.fullReconciliationGeneration
        && i.completedAt === project.lastFullReconciliationAt).flatMap((i) => i.candidates)) {
        if (replacement.pageId !== candidate.pageId || replacement.priorManagedPath !== candidate.priorManagedPath
          || replacement.priorCommitted.ownershipId !== candidate.priorCommitted.ownershipId
          || replacement.priorCommitted.generatedHash !== candidate.priorCommitted.generatedHash
          || !same(replacement.priorCommitted.assets, candidate.priorCommitted.assets)) continue;
        if (this.committer.removalEntryMatches(entry, replacement) || await completedRetirement(replacement)) superseded = true;
      }
      if (superseded) continue;
      pending.push(candidate);
    }
    return pending;
  }
}

module.exports = { RuntimeStorageState };
