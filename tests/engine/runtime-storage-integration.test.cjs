/*
 * Purpose: Checks runtime storage integration behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { createHash } = require("node:crypto");
const { SyncEngine } = require("../../packages/sync-core/src/sync-engine.cjs");
const { SyncProjectStorage } = require("../../packages/storage/src/sync-project-storage.cjs");
const { RuntimeStorageState } = require("../../packages/storage/src/runtime-storage-state.cjs");
const { createAssetCandidate } = require("../../packages/sync-core/src/asset-candidate.cjs");
const { createCommitter, nativeFilesystem } = require("../helpers/native-storage.cjs");
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const read = (root, relative = ".docnest/manifest.json") => fs.readFile(path.join(root, relative));
const manifest = async (root) => JSON.parse(await read(root));
const entry = (value, id) => value.pages.find((p) => p.pageId === id);
function page(id, text = "Notion", image = false) {
  return { pageId: id, title: id, blocks: [
    { id: `block-${id}`, type: "paragraph", richText: [{ text }], children: [] },
    ...(image ? [{ id: "image", type: "image", assetReference: { referenceId: "image", name: "image.png" }, caption: [], children: [] }] : []),
  ] };
}
async function fixture(t, options = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "docnest-b2-")));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const records = new Map([["root", page("root")], ["child", page("child", "Notion", true)]]);
  const nodes = [{ pageId: "root", parentPageId: null, title: "Root" }, { pageId: "child", parentPageId: "root", title: "Child" }];
  const calls = { content: [], assets: [] };
  let instant = 0;
  const controls = { revision: "revision-1", readError: false, assetError: false, complete: true, onRead: null };
  const storage = new SyncProjectStorage({ committer: createCommitter(options), notionAuthoritative: true,
    policyCheckpoint: options.policyCheckpoint });
  const engine = new SyncEngine({ storage, clock: () => `2026-10-26T00:00:${String(++instant).padStart(2, "0")}.000Z`,
    reader: { retrievePage: async (id) => ({ id, last_edited_time: controls.revision }),
      readPage: async (id) => {
        calls.content.push(id);
        if (controls.readError) throw Object.assign(new Error("remote failed"), { code: "retrieval_failed" });
        await controls.onRead?.(id);
        return records.get(id);
      } },
    hierarchyDiscovery: { discover: async () => ({ rootPageId: "root", nodes: [...nodes], complete: controls.complete, failures: [] }) },
    assetRetriever: { retrieve: async (asset) => {
      calls.assets.push(asset.referenceId);
      if (controls.assetError) throw Object.assign(new Error("asset failed"), { code: "retrieval_failed" });
      return createAssetCandidate({ referenceId: asset.referenceId, sourceBlockId: asset.sourceBlockId,
        targetRelativePath: asset.targetRelativePath, bytes: Buffer.from("Notion image") });
    } },
  });
  const run = (mode = "incremental", signal) => engine.run({ storageRoot: root, projectId: "project", rootPageId: "root", mode, signal });
  const initial = await run("full");
  assert.equal(initial.outcome, "success", JSON.stringify(initial));
  calls.content.length = 0; calls.assets.length = 0;
  return { root, storage, engine, run, records, nodes, calls, controls };
}
async function activeFiles(root) {
  const value = await manifest(root);
  const child = entry(value, "child");
  return { child, markdown: child.targetRelativePath, image: child.assets[0].targetRelativePath };
}

for (const kind of ["markdown", "image", "both"]) test(`Notion repairs owned ${kind} drift with unchanged revision and no edit backup`, async (t) => {
  const f = await fixture(t);
  const files = await activeFiles(f.root);
  const expectedMarkdown = await read(f.root, files.markdown);
  const expectedImage = await read(f.root, files.image);
  if (kind !== "image") await fs.writeFile(path.join(f.root, files.markdown), "DISPOSABLE LOCAL EDIT");
  if (kind !== "markdown") await fs.writeFile(path.join(f.root, files.image), "DISPOSABLE IMAGE EDIT");
  const result = await f.run();
  assert.equal(result.outcome, "success", JSON.stringify(result));
  assert.deepEqual(await read(f.root, files.markdown), expectedMarkdown);
  assert.deepEqual(await read(f.root, files.image), expectedImage);
  assert.deepEqual(f.calls.content, ["child"]);
  assert.deepEqual(f.calls.assets, ["image"]);
  for (const name of await fs.readdir(path.join(f.root, ".docnest/quarantine"))) {
    const content = await read(f.root, `.docnest/quarantine/${name}`);
    assert.doesNotMatch(content.toString(), /DISPOSABLE/);
  }
  assert.equal((await fs.readdir(path.join(f.root, ".docnest"))).includes("recovered"), false);
  const after = await manifest(f.root);
  assert.equal(entry(after, "child").generatedHash, hash(expectedMarkdown));
  assert.equal((await f.run()).summary.unchanged, 2);
  assert.equal(f.calls.content.length, 1);
});

test("simultaneous Notion and local edits publish validated Notion content", async (t) => {
  const f = await fixture(t);
  const files = await activeFiles(f.root);
  await fs.writeFile(path.join(f.root, files.markdown), "local drift");
  f.controls.revision = "revision-2";
  f.records.set("child", page("child", "New Notion", true));
  assert.equal((await f.run()).outcome, "success");
  assert.match((await read(f.root, files.markdown)).toString(), /New Notion/);
});

for (const failure of ["readError", "assetError"]) test(`${failure} leaves all current managed bytes intact`, async (t) => {
  const f = await fixture(t);
  const files = await activeFiles(f.root);
  await fs.writeFile(path.join(f.root, files.markdown), "current local bytes");
  await fs.writeFile(path.join(f.root, files.image), "current image bytes");
  f.controls[failure] = true;
  assert.notEqual((await f.run()).outcome, "success");
  assert.equal((await read(f.root, files.markdown)).toString(), "current local bytes");
  assert.equal((await read(f.root, files.image)).toString(), "current image bytes");
});

for (const kind of ["replaced", "symlink", "hardlink", "missing"]) test(`${kind} owned path fails closed`, async (t) => {
  const f = await fixture(t);
  const files = await activeFiles(f.root);
  const target = path.join(f.root, files.markdown);
  await fs.rename(target, `${target}.old`);
  if (kind === "replaced") await fs.writeFile(target, "unmanaged replacement");
  if (kind === "symlink") await fs.symlink(`${target}.old`, target);
  if (kind === "hardlink") await fs.link(`${target}.old`, target);
  assert.notEqual((await f.run()).outcome, "success");
  assert.equal(f.calls.content.length, 0);
  if (kind === "replaced") assert.equal((await fs.readFile(target)).toString(), "unmanaged replacement");
});

test("target inode replaced during retrieval cannot be overwritten", async (t) => {
  const f = await fixture(t);
  const files = await activeFiles(f.root);
  await fs.writeFile(path.join(f.root, files.markdown), "drift");
  f.controls.onRead = async (id) => {
    if (id !== "child") return;
    const target = path.join(f.root, files.markdown);
    await fs.rename(target, `${target}.old`);
    await fs.writeFile(target, "unmanaged racing replacement");
  };
  assert.notEqual((await f.run()).outcome, "success");
  assert.equal((await read(f.root, files.markdown)).toString(), "unmanaged racing replacement");
});

test("native precondition rejects target replacement after JS preflight", async (t) => {
  let armed = false;
  let root, relative;
  const f = await fixture(t, { safeCommitCheckpoint: async (name, detail) => {
    if (armed && name === "before_bundle_participant_mutation" && detail.kind === "page") {
      armed = false;
      const target = path.join(root, relative);
      await fs.rename(target, `${target}.displaced`);
      await fs.writeFile(target, "UNMANAGED AFTER PREFLIGHT");
    }
  } });
  root = f.root; relative = (await activeFiles(root)).markdown;
  await fs.writeFile(path.join(root, relative), "drift");
  armed = true;
  assert.notEqual((await f.run()).outcome, "success");
  assert.equal((await read(root, relative)).toString(), "UNMANAGED AFTER PREFLIGHT");
});

test("checked native movement rejects wrong inode and hard links", async (t) => {
  const f = await fixture(t);
  const file = (await activeFiles(f.root)).markdown;
  const native = nativeFilesystem(f.root);
  const observed = await native.inspectEntry(file);
  const identity = { type: "file", device: observed.device, inode: observed.inode, size: observed.size };
  await assert.rejects(native.moveExclusive(file, "unexpected.md", { source: { ...identity, inode: "0" }, destination: null }), { code: "IDENTITY_CHANGED" });
  await fs.link(path.join(f.root, file), path.join(f.root, "hardlink.md"));
  await assert.rejects(native.moveExclusive(file, "unexpected.md", { source: identity, destination: null }), { code: "IDENTITY_CHANGED" });
  assert.ok(await read(f.root, file));
  await assert.rejects(fs.stat(path.join(f.root, "unexpected.md")), { code: "ENOENT" });
});

for (const state of ["unresolved", "keep_local"]) test(`explicit ${state} migration preserves history and has byte-exact rollback`, async (t) => {
  const f = await fixture(t);
  const files = await activeFiles(f.root);
  await fs.writeFile(path.join(f.root, files.markdown), "legacy drift");
  await createCommitter().recordConflict({ storageRoot: f.root, projectId: "project", pageId: "child" });
  if (state === "keep_local") {
    const value = await manifest(f.root); value.pages.find((p) => p.pageId === "child").conflict.state = state;
    await fs.writeFile(path.join(f.root, ".docnest/manifest.json"), JSON.stringify(value));
  }
  const prior = await read(f.root);
  assert.notEqual((await f.run()).outcome, "success");
  assert.deepEqual(await read(f.root), prior);
  const adapter = new RuntimeStorageState(createCommitter());
  const plan = await adapter.migrationPlan({ storageRoot: f.root, projectId: "project" });
  const input = { storageRoot: f.root, projectId: "project", approval: { projectId: "project", manifestHash: plan.manifestHash, storageIdentity: plan.storageIdentity } };
  await assert.rejects(adapter.migrate({ ...input, approval: null }), { code: "MIGRATION_APPROVAL_REQUIRED" });
  await adapter.migrate(input);
  const next = JSON.parse(await read(f.root));
  const expected = JSON.parse(prior); delete entry(expected, "child").conflict;
  assert.deepEqual(next, expected);
  await adapter.migrate({ ...input, restore: true });
  assert.deepEqual(await read(f.root), prior);
  await adapter.migrate(input);
  assert.equal((await f.run()).outcome, "success");
  assert.doesNotMatch((await read(f.root, files.markdown)).toString(), /legacy drift/);
  await assert.rejects(adapter.migrate({ ...input, restore: true }), { code: "STALE_EVIDENCE" });
});

test("Full persists cleanup before marker; native archive retained and acknowledged exactly once", async (t) => {
  const f = await fixture(t);
  const files = await activeFiles(f.root);
  const original = await read(f.root, files.markdown);
  f.nodes.pop();
  const result = await f.run("full");
  assert.equal(result.outcome, "success");
  assert.equal(result.removalCandidates.length, 1);
  assert.equal((await f.storage.cleanupState({ storageRoot: f.root, projectId: "project" })).pendingCount, 1);
  assert.equal((await f.storage.applyRemovalCandidate({ storageRoot: f.root, candidate: result.removalCandidates[0] })).status, "removed");
  const archives = await fs.readdir(path.join(f.root, ".docnest/archive"));
  assert.equal(archives.length, 2);
  assert.ok((await Promise.all(archives.map((name) => read(f.root, `.docnest/archive/${name}`)))).some((b) => b.equals(original)));
  assert.equal(entry(await manifest(f.root), "child"), undefined);
  assert.equal((await f.storage.cleanupState({ storageRoot: f.root, projectId: "project" })).pendingCount, 0);
  assert.equal((await f.run()).outcome, "success");
  assert.deepEqual(await fs.readdir(path.join(f.root, ".docnest/archive")), archives);
});

test("archive failure survives restart and successful Incremental without forgetting intent", async (t) => {
  let failArchive = false;
  const factory = (root) => {
    const native = nativeFilesystem(root);
    return { inspectEntry: native.inspectEntry.bind(native), publishExclusive: native.publishExclusive.bind(native),
      exchangeEntries: native.exchangeEntries.bind(native), moveExclusive: async (...args) => {
        if (failArchive) throw Object.assign(new Error("archive unavailable"), { mutationState: "not_applied", durability: "not_attempted" });
        return native.moveExclusive(...args);
      } };
  };
  const f = await fixture(t, { safeFilesystemFactory: factory });
  f.nodes.pop();
  const full = await f.run("full");
  failArchive = true;
  assert.notEqual((await f.storage.applyRemovalCandidate({ storageRoot: f.root, candidate: full.removalCandidates[0] })).status, "removed");
  const restarted = new SyncProjectStorage({ committer: createCommitter({ safeFilesystemFactory: factory }), notionAuthoritative: true });
  f.engine.storage = restarted;
  const incremental = await f.run();
  assert.equal(incremental.outcome, "success");
  assert.equal(incremental.summary.unchanged, 1);
  const pending = await restarted.cleanupState({ storageRoot: f.root, projectId: "project" });
  assert.equal(pending.pendingCount, 1);
  failArchive = false;
  assert.equal((await restarted.applyRemovalCandidate({ storageRoot: f.root, candidate: pending.candidates[0] })).status, "removed");
  assert.equal((await restarted.cleanupState({ storageRoot: f.root, projectId: "project" })).pendingCount, 0);
});

test("crash between cleanup intent and Full marker preserves durable Attention", async (t) => {
  let stop = false;
  const f = await fixture(t, { policyCheckpoint: (name) => { if (stop && name === "after_cleanup_intent_before_full_marker") throw new Error("crash before marker"); } });
  const before = (await manifest(f.root)).projects[0].fullReconciliationGeneration;
  f.nodes.pop(); stop = true;
  assert.notEqual((await f.run("full")).outcome, "success");
  assert.equal((await manifest(f.root)).projects[0].fullReconciliationGeneration, before);
  assert.equal((await f.storage.cleanupState({ storageRoot: f.root, projectId: "project" })).pendingCount, 1);
  stop = false;
  const full = await f.run("full");
  assert.equal(full.outcome, "success");
  const pending = await f.storage.cleanupState({ storageRoot: f.root, projectId: "project" });
  assert.equal(pending.pendingCount, 1);
  assert.equal((await f.storage.applyRemovalCandidate({ storageRoot: f.root, candidate: pending.candidates[0] })).status, "removed");
  assert.equal((await f.storage.cleanupState({ storageRoot: f.root, projectId: "project" })).pendingCount, 0);
});

for (const checkpoint of ["after_managed_intent_publication", "after_managed_mutation", "before_managed_manifest_publication"]) test(`native archive restart recovers ${checkpoint} exactly once`, async (t) => {
  let stop = false;
  const f = await fixture(t, { safeCommitCheckpoint: (name) => { if (stop && name === checkpoint) throw new Error("archive crash"); } });
  f.nodes.pop();
  const full = await f.run("full");
  stop = true;
  await assert.rejects(f.storage.applyRemovalCandidate({ storageRoot: f.root, candidate: full.removalCandidates[0] }), /archive crash/);
  stop = false;
  const restarted = new SyncProjectStorage({ committer: createCommitter(), notionAuthoritative: true });
  assert.equal((await restarted.load({ storageRoot: f.root, projectId: "project", rootPageId: "root" })).status, "ready");
  assert.equal((await restarted.cleanupState({ storageRoot: f.root, projectId: "project" })).pendingCount, 0);
  assert.equal((await fs.readdir(path.join(f.root, ".docnest/archive"))).length, 2);
});

test("incomplete discovery, reappearance and stale ownership never retire unrelated bytes", async (t) => {
  const f = await fixture(t);
  f.nodes.pop(); f.controls.complete = false;
  assert.equal((await f.run("full")).removalCandidates.length, 0);
  assert.equal((await f.storage.cleanupState({ storageRoot: f.root, projectId: "project" })).pendingCount, 0);
  f.controls.complete = true;
  const full = await f.run("full");
  const value = await manifest(f.root); entry(value, "child").ownershipId = "different-owner";
  await fs.writeFile(path.join(f.root, ".docnest/manifest.json"), JSON.stringify(value));
  await assert.rejects(f.storage.applyRemovalCandidate({ storageRoot: f.root, candidate: full.removalCandidates[0] }));
  assert.equal((await f.storage.cleanupState({ storageRoot: f.root, projectId: "project" })).pendingCount, 1);
});

test("new complete Full safely re-proposes stale cleanup and preserves reappeared pages", async (t) => {
  const f = await fixture(t);
  const child = f.nodes.pop();
  const first = await f.run("full");
  const second = await f.run("full");
  assert.notEqual(first.removalCandidates[0].evidence.generation, second.removalCandidates[0].evidence.generation);
  assert.equal((await f.storage.applyRemovalCandidate({ storageRoot: f.root, candidate: first.removalCandidates[0] })).status, "stale_evidence");
  assert.equal((await f.storage.cleanupState({ storageRoot: f.root, projectId: "project" })).pendingCount, 1);
  f.nodes.push(child);
  assert.equal((await f.run("full")).outcome, "success");
  assert.equal((await f.storage.cleanupState({ storageRoot: f.root, projectId: "project" })).pendingCount, 0);
  assert.ok(entry(await manifest(f.root), "child"));
  assert.equal((await fs.readdir(path.join(f.root, ".docnest"))).includes("archive"), false);
});

test("archive tampering cannot be acknowledged as completed cleanup", async (t) => {
  const f = await fixture(t); f.nodes.pop();
  const full = await f.run("full");
  await f.storage.applyRemovalCandidate({ storageRoot: f.root, candidate: full.removalCandidates[0] });
  const [archive] = await fs.readdir(path.join(f.root, ".docnest/archive"));
  await fs.writeFile(path.join(f.root, ".docnest/archive", archive), "changed archive");
  await assert.rejects(f.storage.cleanupState({ storageRoot: f.root, projectId: "project" }), { code: "ARCHIVE_EVIDENCE_CHANGED" });
});

for (const checkpoint of ["after_policy_snapshot", "after_transaction_intent_publication", "after_manifest_mutation"]) test(`runtime migration recovers ${checkpoint} with exact restore`, async (t) => {
  const f = await fixture(t);
  await createCommitter().recordConflict({ storageRoot: f.root, projectId: "project", pageId: "child" });
  const prior = await read(f.root);
  const adapter = new RuntimeStorageState(createCommitter(), { checkpoint: (name) => { if (name === checkpoint) throw new Error("migration stop"); } });
  const plan = await adapter.migrationPlan({ storageRoot: f.root, projectId: "project" });
  const input = { storageRoot: f.root, projectId: "project", approval: plan };
  await assert.rejects(adapter.migrate(input), /migration stop/);
  const restarted = new RuntimeStorageState(createCommitter());
  await restarted.migrate(input);
  assert.equal((await restarted.migrate(input)).status, "already_applied");
  await restarted.migrate({ ...input, restore: true });
  assert.deepEqual(await read(f.root), prior);
});

for (const checkpoint of ["after_bundle_intent_publication", "after_bundle_participant_mutation", "after_bundle_manifest_publication"]) test(`authoritative repair survives ${checkpoint} without retaining edit history`, async (t) => {
  let stop = false;
  const f = await fixture(t, { safeCommitCheckpoint: (name) => { if (stop && name === checkpoint) throw new Error("repair stop"); } });
  const files = await activeFiles(f.root);
  await fs.writeFile(path.join(f.root, files.markdown), "DISPOSABLE REPAIR BYTES");
  stop = true;
  assert.notEqual((await f.run()).outcome, "success");
  stop = false;
  const storage = new SyncProjectStorage({ committer: createCommitter(), notionAuthoritative: true });
  const state = await storage.load({ storageRoot: f.root, projectId: "project", rootPageId: "root" });
  assert.equal(state.status, "ready");
  assert.equal(state.pages.find((p) => p.entry.pageId === "child").valid, true);
  for (const name of await fs.readdir(path.join(f.root, ".docnest/quarantine"))) {
    assert.doesNotMatch((await read(f.root, `.docnest/quarantine/${name}`)).toString(), /DISPOSABLE REPAIR BYTES/);
  }
});

test("explicit native durability failure cannot be promoted to a successful repair", async (t) => {
  let armed = false;
  const factory = (root) => {
    const native = nativeFilesystem(root);
    return { inspectEntry: native.inspectEntry.bind(native), publishExclusive: native.publishExclusive.bind(native),
      exchangeEntries: async (...args) => {
        const result = await native.exchangeEntries(...args);
        if (armed && !args[1].startsWith(".docnest/")) throw Object.assign(new Error("fsync failed after applied"), { mutationState: "applied", durability: "failed" });
        return result;
      }, moveExclusive: native.moveExclusive.bind(native) };
  };
  const f = await fixture(t, { safeFilesystemFactory: factory });
  const files = await activeFiles(f.root);
  await fs.writeFile(path.join(f.root, files.markdown), "uncommitted prior bytes");
  armed = true;
  assert.notEqual((await f.run()).outcome, "success");
  const restarted = new SyncProjectStorage({ committer: createCommitter(), notionAuthoritative: true });
  assert.equal((await restarted.load({ storageRoot: f.root, projectId: "project", rootPageId: "root" })).status, "conflict");
});

test("cancellation and a concurrent writer preserve current bytes before safe publication", async (t) => {
  const f = await fixture(t);
  const files = await activeFiles(f.root);
  await fs.writeFile(path.join(f.root, files.markdown), "cancel-preserved bytes");
  let release, began;
  const gate = new Promise((resolve) => { release = resolve; });
  const started = new Promise((resolve) => { began = resolve; });
  f.controls.onRead = async (id) => { if (id === "child") { began(); await gate; } };
  const controller = new AbortController();
  const first = f.run("incremental", controller.signal);
  await started;
  const second = await f.run();
  assert.equal(second.outcome, "failed");
  assert.equal(second.failures[0].category, "ACTIVE_WRITER");
  controller.abort(); release();
  assert.equal((await first).outcome, "canceled");
  assert.equal((await read(f.root, files.markdown)).toString(), "cancel-preserved bytes");
});

test("confirmed removal archives drift on the same owned object as retirement policy", async (t) => {
  const f = await fixture(t);
  const files = await activeFiles(f.root);
  await fs.writeFile(path.join(f.root, files.markdown), "retired owned bytes");
  f.nodes.pop();
  const full = await f.run("full");
  assert.equal(full.removalCandidates[0].priorCommitted.validAtRunStart, false);
  assert.equal((await f.storage.applyRemovalCandidate({ storageRoot: f.root, candidate: full.removalCandidates[0] })).status, "removed");
  const filesInArchive = await fs.readdir(path.join(f.root, ".docnest/archive"));
  assert.ok((await Promise.all(filesInArchive.map((file) => read(f.root, `.docnest/archive/${file}`)))).some((b) => b.toString() === "retired owned bytes"));
  assert.equal((await f.storage.cleanupState({ storageRoot: f.root, projectId: "project" })).pendingCount, 0);
});

test("explicit migration can bind hash-matching legacy files without native page journals", async (t) => {
  const f = await fixture(t);
  const files = await activeFiles(f.root);
  await fs.rename(path.join(f.root, ".docnest/page-transactions"), path.join(f.root, "retained-synthetic-history"));
  const value = await manifest(f.root);
  const child = entry(value, "child");
  child.conflict = { state: "unresolved", ownershipId: child.ownershipId, generatedHash: child.generatedHash,
    observedLocalHash: child.generatedHash, observedAssets: child.assets.map((a) => ({ referenceId: a.referenceId,
      targetRelativePath: a.targetRelativePath, observedLocalHash: a.contentHash })) };
  await fs.writeFile(path.join(f.root, ".docnest/manifest.json"), JSON.stringify(value));
  const adapter = new RuntimeStorageState(createCommitter());
  const approval = await adapter.migrationPlan({ storageRoot: f.root, projectId: "project" });
  await adapter.migrate({ storageRoot: f.root, projectId: "project", approval });
  await fs.writeFile(path.join(f.root, files.markdown), "post-migration drift");
  assert.equal((await f.run()).outcome, "success");
  assert.doesNotMatch((await read(f.root, files.markdown)).toString(), /post-migration drift/);
});

test("incomplete newer discovery durably blocks old cleanup through later Incremental", async (t) => {
  const f = await fixture(t);
  f.nodes.pop();
  const full = await f.run("full");
  const candidate = full.removalCandidates[0];
  f.controls.complete = false;
  assert.notEqual((await f.run("full")).outcome, "success");
  assert.equal((await manifest(f.root)).projects[0].lastHierarchyDiscovery.complete, false);
  assert.equal((await f.storage.applyRemovalCandidate({ storageRoot: f.root, candidate })).status, "stale_evidence");
  await f.run("incremental");
  assert.equal((await f.storage.applyRemovalCandidate({ storageRoot: f.root, candidate })).status, "stale_evidence");
  assert.equal((await f.storage.cleanupState({ storageRoot: f.root, projectId: "project" })).pendingCount, 1);
  assert.ok(entry(await manifest(f.root), "child"));
  f.controls.complete = true;
  await f.run("full");
  const pending = await f.storage.cleanupState({ storageRoot: f.root, projectId: "project" });
  assert.equal(pending.pendingCount, 1);
  await f.storage.applyRemovalCandidate({ storageRoot: f.root, candidate: pending.candidates[0] });
  assert.equal((await f.storage.cleanupState({ storageRoot: f.root, projectId: "project" })).pendingCount, 0);
});

test("native reparent/rename repairs drift and refuses an unmanaged destination", async (t) => {
  const f = await fixture(t);
  const original = await activeFiles(f.root);
  await fs.writeFile(path.join(f.root, original.markdown), "moved local drift");
  await fs.writeFile(path.join(f.root, original.image), "moved image drift");
  f.nodes[1].title = "Renamed";
  const { planHierarchyPaths } = require("../../packages/sync-core/src/hierarchy-path-planner.cjs");
  const planned = planHierarchyPaths({ pages: f.nodes }).pages.find((p) => p.pageId === "child").relativeMarkdownPath;
  await fs.mkdir(path.dirname(path.join(f.root, planned)), { recursive: true });
  await fs.writeFile(path.join(f.root, planned), "unmanaged destination");
  assert.notEqual((await f.run("full")).outcome, "success");
  assert.equal((await read(f.root, planned)).toString(), "unmanaged destination");
  assert.equal((await read(f.root, original.markdown)).toString(), "moved local drift");
  await fs.unlink(path.join(f.root, planned));
  assert.equal((await f.run("full")).outcome, "success");
  const moved = await activeFiles(f.root);
  assert.equal(moved.markdown, planned);
  assert.doesNotMatch((await read(f.root, moved.markdown)).toString(), /local drift/);
  assert.equal((await read(f.root, moved.image)).toString(), "Notion image");
  await assert.rejects(fs.stat(path.join(f.root, original.markdown)), { code: "ENOENT" });
});

test("runtime migration inventory rejects unknown metadata and active writers without changes", async (t) => {
  const f = await fixture(t);
  const adapter = new RuntimeStorageState(createCommitter());
  const before = await read(f.root);
  await fs.writeFile(path.join(f.root, ".docnest/future-transaction.json"), "{}");
  await assert.rejects(adapter.migrationPlan({ storageRoot: f.root, projectId: "project" }), { code: "UNSUPPORTED_METADATA" });
  await fs.unlink(path.join(f.root, ".docnest/future-transaction.json"));
  await createCommitter().withSyncRunLock(f.root, async () => {
    await assert.rejects(adapter.migrationPlan({ storageRoot: f.root, projectId: "project" }), { code: "ACTIVE_WRITER" });
  });
  assert.deepEqual(await read(f.root), before);
});
