/*
 * Purpose: Checks migration foundation behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { MigrationFoundation } = require("../../packages/storage/src/migration-foundation.cjs");
const { nativeFilesystem, createCommitter } = require("../helpers/native-storage.cjs");
const hash = (value) => createHash("sha256").update(value).digest("hex");
const time = "2026-10-26T00:00:00.000Z";
const manifestPath = ".docnest/manifest.json";
const read = (root, file = manifestPath) => fs.readFile(path.join(root, file));
const foundation = (checkpoint) => new MigrationFoundation({ synthetic: true,
  committer: createCommitter(), safeFilesystemFactory: nativeFilesystem, checkpoint });
function metadata() {
  return { version: 1, pages: [{ projectId: "project", pageId: "child", ownershipId: "owner",
    targetRelativePath: "Child/index.md", generatedHash: hash("generated"),
    assets: [{ referenceId: "image", sourceBlockId: "block", targetRelativePath: "Child/assets/image.png",
      contentHash: hash("image"), required: true }] }], projects: [{ projectId: "project", rootPageId: "root",
    authoritativeHierarchy: [{ pageId: "root", parentPageId: null, title: "PRIVATE TITLE" }],
    content: [{ pageId: "child", revision: "unchanged-revision", pageReferenceIds: [] }],
    lastSuccessfulSyncAt: time, lastHierarchyDiscovery: { completedAt: time, complete: true },
    lastFullReconciliationAt: time, fullReconciliationGeneration: 1 }] };
}
async function fixture(t, value = metadata()) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "docnest-r04b1-")));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  if (value !== null) {
    await fs.mkdir(path.join(root, ".docnest"));
    // Deliberately noncanonical whitespace for byte-exact rollback.
    await fs.writeFile(path.join(root, manifestPath), JSON.stringify(value));
    await fs.mkdir(path.join(root, "Child/assets"), { recursive: true });
    await fs.writeFile(path.join(root, "Child/index.md"), "generated");
    await fs.writeFile(path.join(root, "Child/assets/image.png"), "image");
  }
  return root;
}
const inspect = (root, instance = foundation()) => instance.inspect({ storageRoot: root, projectId: "project" });
async function tree(root) {
  const result = {};
  async function visit(directory, prefix = "") {
    for (const name of (await fs.readdir(directory)).sort()) {
      const relative = prefix + name;
      const status = await fs.lstat(path.join(directory, name));
      if (status.isDirectory()) await visit(path.join(directory, name), `${relative}/`);
      else result[relative] = status.isSymbolicLink() ? "symlink" : (await read(root, relative)).toString("base64");
    }
  }
  await visit(root);
  return result;
}
function conflict(value, state) {
  const entry = value.pages[0];
  entry.conflict = { state, ownershipId: entry.ownershipId, generatedHash: entry.generatedHash,
    observedLocalHash: hash("edited"), observedAssets: [{ referenceId: "image",
      targetRelativePath: "Child/assets/image.png", observedLocalHash: hash("image") }] };
  return value;
}
function removal(value = metadata()) {
  const entry = value.pages[0];
  return { projectId: "project", pageId: "child", priorManagedPath: entry.targetRelativePath,
    priorCommitted: { ownershipId: entry.ownershipId, generatedHash: entry.generatedHash,
      validAtRunStart: true, assets: entry.assets }, evidence: { mode: "full", rootPageId: "root",
      completedAt: time, hierarchyComplete: true, generation: 1 } };
}
async function simulateRetiredMetadata(root) {
  const value = JSON.parse(await read(root));
  value.pages = [];
  value.projects[0].content = [];
  await fs.writeFile(path.join(root, manifestPath), JSON.stringify(value));
}

test("inventory is deterministic, read-only and sanitized", async (t) => {
  const root = await fixture(t);
  await fs.writeFile(path.join(root, "unmanaged.txt"), "PRIVATE DOCUMENT secret-token");
  const before = await tree(root);
  const first = await inspect(root);
  assert.deepEqual(await inspect(root), first);
  assert.deepEqual(await tree(root), before);
  assert.equal(first.version, 1);
  assert.equal(first.writeAuthorized, false);
  assert.equal(first.pages[0].active, true);
  assert.equal(first.pages[0].b2RepairEligible, false);
  assert.doesNotMatch(JSON.stringify(first), /PRIVATE|secret-token|generated"|sourceMap/);
  assert.equal(first.projects[0].content[0].revision, "unchanged-revision");
});

test("absent manifest is uninitialized and authorizes no writes", async (t) => {
  const root = await fixture(t, null);
  await fs.writeFile(path.join(root, "index.md"), "unmanaged");
  const before = await tree(root);
  assert.equal((await inspect(root)).status, "uninitialized");
  assert.deepEqual(await tree(root), before);
  await assert.rejects(foundation().stage({ storageRoot: root, projectId: "project" }), { code: "NEEDS_RECOVERY" });
});

for (const state of ["unresolved", "keep_local"]) test(`legacy ${state} inventories without preserving edits`, async (t) => {
  const root = await fixture(t, conflict(metadata(), state));
  await fs.writeFile(path.join(root, "Child/index.md"), "edited");
  const before = await tree(root);
  const plan = await inspect(root);
  assert.equal(plan.pages[0].legacyConflict, state);
  assert.equal(plan.pages[0].b2RepairEligible, true);
  assert.equal(plan.projects[0].content[0].revision, "unchanged-revision");
  assert.deepEqual(await tree(root), before);
});

for (const file of ["Child/index.md", "Child/assets/image.png"]) test(`unchanged remote revision, drift in ${file} is repair eligible only for B2`, async (t) => {
  const root = await fixture(t);
  await fs.writeFile(path.join(root, file), "drift");
  const plan = await inspect(root);
  assert.equal(plan.pages[0].active, false);
  assert.equal(plan.pages[0].b2RepairEligible, true);
  assert.equal(plan.pages[0].requiresValidatedNotionContent, true);
  assert.equal((await read(root, file)).toString(), "drift");
});

for (const [label, change] of [
  ["unknown version", (v) => { v.version = 2; }],
  ["unknown fields", (v) => { v.token = "secret-token"; }],
  ["bad hash", (v) => { v.pages[0].generatedHash = "bad"; }],
  ["missing ownership", (v) => { delete v.pages[0].ownershipId; }],
  ["malformed assets", (v) => { v.pages[0].assets[0].required = "yes"; }],
  ["traversal", (v) => { v.pages[0].targetRelativePath = "../outside.md"; }],
  ["reserved path", (v) => { v.pages[0].targetRelativePath = ".docnest/unowned"; }],
  ["project crossing", (v) => { v.pages[0].projectId = "other"; }],
  ["case collision", (v) => { v.pages[0].assets[0].targetRelativePath = "child/INDEX.md"; }],
]) test(`inventory rejects ${label} without mutation`, async (t) => {
  const value = metadata(); change(value);
  const root = await fixture(t, value);
  const before = await tree(root);
  await assert.rejects(inspect(root));
  assert.deepEqual(await tree(root), before);
});

test("malformed JSON and symlinked metadata fail closed", async (t) => {
  const root = await fixture(t);
  await fs.writeFile(path.join(root, manifestPath), "{bad");
  await assert.rejects(inspect(root), { code: "INVALID_MANIFEST" });
  await fs.rename(path.join(root, manifestPath), path.join(root, "unmanaged.json"));
  await fs.symlink(path.join(root, "unmanaged.json"), path.join(root, manifestPath));
  await assert.rejects(inspect(root));
  assert.equal((await read(root, "unmanaged.json")).toString(), "{bad");
});

test("symlink in optional asset or page parents is rejected", async (t) => {
  const root = await fixture(t);
  await fs.rename(path.join(root, "Child"), path.join(root, "Unmanaged"));
  await fs.symlink(path.join(root, "Unmanaged"), path.join(root, "Child"));
  await assert.rejects(inspect(root));
  assert.equal((await read(root, "Unmanaged/index.md")).toString(), "generated");
});

test("unknown metadata and incomplete legacy transactions block staging", async (t) => {
  const root = await fixture(t);
  const entry = metadata().pages[0];
  const intent = { version: 1, projectId: "project", pageId: "child", targetRelativePath: entry.targetRelativePath,
    stagedRelativePath: "Child/.index.md.docnest-stage-test", previousGeneratedHash: entry.generatedHash,
    candidateGeneratedHash: entry.generatedHash, nextEntry: entry };
  await fs.writeFile(path.join(root, ".docnest/page-commit-intent.json"), JSON.stringify(intent));
  await fs.writeFile(path.join(root, ".docnest/future.json"), "{}");
  const plan = await inspect(root);
  assert.ok(plan.indicators.includes("legacy_transaction"));
  assert.ok(plan.indicators.includes("unknown_metadata"));
  const before = await tree(root);
  await assert.rejects(foundation().stage({ storageRoot: root, projectId: "project" }));
  assert.deepEqual(await tree(root), before);
});

test("temporary fixture restriction is explicit and cannot target a real mirror", async (t) => {
  assert.throws(() => new MigrationFoundation({ synthetic: false }), { code: "SYNTHETIC_ONLY" });
  await assert.rejects(inspect(__dirname), { code: "SYNTHETIC_ONLY" });
});

for (const checkpoint of ["after_transaction_intent_publication", "before_manifest_mutation", "after_manifest_mutation", "after_native_applied_before_record"]) {
  test(`metadata rollback survives ${checkpoint} and repeated restart`, async (t) => {
    const root = await fixture(t, conflict(metadata(), "keep_local"));
    await fs.writeFile(path.join(root, "Child/index.md"), "disposable edit");
    const prior = await read(root);
    const run = { storageRoot: root, projectId: "project" };
    const instance = foundation((name) => { if (name === checkpoint) throw new Error("injected stop"); });
    await instance.stage(run);
    assert.deepEqual(await instance.stage(run), await foundation().stage(run));
    await assert.rejects(instance.publish(run), /injected stop/);
    const inventory = await inspect(root);
    assert.ok(inventory.indicators.includes("incomplete_transaction"));
    await foundation().publish(run);
    assert.equal((await foundation().publish(run)).status, "already_applied");
    const next = JSON.parse(await read(root));
    const expected = JSON.parse(prior); delete expected.pages[0].conflict;
    assert.deepEqual(next, expected);
    await foundation().publish({ ...run, restore: true });
    assert.deepEqual(await read(root), prior);
    assert.equal((await foundation().publish({ ...run, restore: true })).status, "already_applied");
    assert.equal((await read(root, "Child/index.md")).toString(), "disposable edit");
    const files = Object.keys(await tree(root));
    assert.equal(files.some((file) => file.includes("recovered")), false);
    // Snapshots contain metadata alone: no generated bytes or edit copies.
    assert.doesNotMatch((await read(root, ".docnest/b1-synthetic/legacy-manifest.json")).toString(), /disposable edit/);
  });
}

test("interruption during staging is retryable; corrupt snapshot is never restored", async (t) => {
  const root = await fixture(t, conflict(metadata(), "unresolved"));
  const run = { storageRoot: root, projectId: "project" };
  const instance = foundation();
  const put = instance.put.bind(instance);
  instance.put = async (...args) => { await put(...args); throw new Error("staging stop"); };
  const prior = await read(root);
  await assert.rejects(instance.stage(run), /staging stop/);
  assert.deepEqual(await read(root), prior);
  await foundation().stage(run);
  await foundation().publish(run);
  const active = await read(root);
  await fs.writeFile(path.join(root, ".docnest/b1-synthetic/legacy-manifest.json"), "{}");
  await assert.rejects(foundation().publish({ ...run, restore: true }), { code: "INVALID_SNAPSHOT" });
  assert.deepEqual(await read(root), active);
});

test("pending Full cleanup survives failure, ordinary Incremental state save and restart", async (t) => {
  const root = await fixture(t);
  const run = { storageRoot: root };
  await foundation().proposeCleanup({ ...run, candidate: removal() });
  let applied = 0;
  const receipts = { has: async (key) => !!(await fs.stat(path.join(root, `receipt-${key}`)).catch(() => null)),
    apply: async (key) => { applied++; await simulateRetiredMetadata(root);
      await fs.writeFile(path.join(root, `receipt-${key}`), "retired synthetic"); } };
  await assert.rejects(foundation().retryCleanup({ ...run, receipts: { ...receipts, apply: async () => { throw new Error("archive failed"); } } }), /archive failed/);
  // This is the same project-state writer used by an ordinary successful run.
  const { SyncProjectStorage } = require("../../packages/storage/src/sync-project-storage.cjs");
  await new SyncProjectStorage({ committer: createCommitter() }).saveProjectState({ ...run,
    project: { ...metadata().projects[0], lastSuccessfulSyncAt: "2026-10-26T01:00:00.000Z" } });
  assert.equal((await foundation().pending(run)).length, 1);
  assert.deepEqual(await foundation().cleanupStatus(run), { status: "attention", pendingCount: 1 });
  assert.ok((await inspect(root)).indicators.includes("pending_cleanup"));
  assert.equal((await read(root, "Child/index.md")).toString(), "generated");
  await foundation().retryCleanup({ ...run, receipts });
  await foundation().retryCleanup({ ...run, receipts });
  assert.equal(applied, 1);
  assert.equal((await foundation().pending(run)).length, 0);
  assert.deepEqual(await foundation().cleanupStatus(run), { status: "clear", pendingCount: 0 });
});

test("durable receipt closes archive-copy/acknowledgement crash window", async (t) => {
  const root = await fixture(t);
  const run = { storageRoot: root };
  await foundation().proposeCleanup({ ...run, candidate: removal() });
  let copies = 0;
  let interrupted = false;
  const receipts = { has: async (key) => !!(await fs.stat(path.join(root, `receipt-${key}`)).catch(() => null)),
    apply: async (key) => {
      if (!await fs.stat(path.join(root, `archive-${key}`)).catch(() => null)) {
        copies++; await fs.writeFile(path.join(root, `archive-${key}`), "synthetic archive-copy receipt");
      }
      if (!interrupted) { interrupted = true; throw new Error("restart after copy"); }
      await simulateRetiredMetadata(root);
      await fs.writeFile(path.join(root, `receipt-${key}`), "synthetic completed-retirement receipt");
    } };
  await assert.rejects(foundation().retryCleanup({ ...run, receipts }), /restart after copy/);
  assert.equal((await foundation().pending(run)).length, 1);
  await foundation().retryCleanup({ ...run, receipts });
  assert.equal(copies, 1);
  assert.equal((await foundation().pending(run)).length, 0);
});

test("archive copy or claimed receipt cannot acknowledge an active managed entry", async (t) => {
  const root = await fixture(t);
  await foundation().proposeCleanup({ storageRoot: root, candidate: removal() });
  await assert.rejects(foundation().retryCleanup({ storageRoot: root,
    receipts: { has: async () => true } }), { code: "RETIREMENT_INCOMPLETE" });
  assert.equal((await foundation().pending({ storageRoot: root })).length, 1);
});

test("stale generations, ownership changes and incomplete remote evidence cannot replay", async (t) => {
  const root = await fixture(t);
  const run = { storageRoot: root };
  const bad = removal(); bad.evidence.hierarchyComplete = false;
  await assert.rejects(foundation().proposeCleanup({ ...run, candidate: bad }));
  await foundation().proposeCleanup({ ...run, candidate: removal() });
  const value = metadata(); value.pages[0].ownershipId = "new-owner";
  await fs.writeFile(path.join(root, manifestPath), JSON.stringify(value));
  await assert.rejects(foundation().retryCleanup({ ...run, receipts: { has: async () => true } }), { code: "STALE_CLEANUP" });
  value.pages[0].ownershipId = "owner"; value.projects[0].fullReconciliationGeneration = 2;
  await fs.writeFile(path.join(root, manifestPath), JSON.stringify(value));
  await assert.rejects(foundation().retryCleanup({ ...run, receipts: { has: async () => true } }), { code: "STALE_CLEANUP" });
  assert.equal((await foundation().pending(run)).length, 1);
});

test("inventory reuses native committed journal readers and preserves run history", async (t) => {
  const root = await fixture(t, null);
  const { convertPageToCandidate } = require("../../packages/sync-core/src/markdown-converter.cjs");
  const candidate = convertPageToCandidate({ projectId: "project", targetRelativePath: "index.md",
    page: { pageId: "root", title: "Synthetic", blocks: [] } });
  await createCommitter().commit({ storageRoot: root, candidate });
  const before = await tree(root);
  const plan = await inspect(root);
  assert.ok(plan.transactions.some((item) => item.kind === "page-transactions" && item.phase === "manifest_advanced"));
  assert.ok(plan.transactions.some((item) => item.kind === "transactions" && item.phase === "manifest_advanced"));
  assert.deepEqual(await tree(root), before);
  await foundation().stage({ storageRoot: root, projectId: "project" });
  for (const file of Object.keys(before).filter((file) => file.includes("transactions/"))) {
    assert.equal((await read(root, file)).toString("base64"), before[file]);
  }
});

test("unsupported legacy intent and malformed native journal fail closed", async (t) => {
  const root = await fixture(t);
  await fs.writeFile(path.join(root, ".docnest/page-commit-intent.json"), "{}");
  await assert.rejects(inspect(root), { code: "INVALID_TRANSACTION" });
  await fs.unlink(path.join(root, ".docnest/page-commit-intent.json"));
  await fs.mkdir(path.join(root, ".docnest/page-transactions/broken"), { recursive: true });
  await fs.writeFile(path.join(root, ".docnest/page-transactions/broken/0001-prepared.json"), "{}");
  await assert.rejects(inspect(root));
});

test("optional assets still require safe paths", async (t) => {
  const value = metadata(); value.pages[0].assets[0].required = false;
  const root = await fixture(t, value);
  await fs.unlink(path.join(root, "Child/assets/image.png"));
  await fs.symlink(path.join(root, "Child/index.md"), path.join(root, "Child/assets/image.png"));
  await assert.rejects(inspect(root));
});

test("unmanaged staging collision and intervening metadata are preserved", async (t) => {
  const root = await fixture(t);
  await fs.mkdir(path.join(root, ".docnest/b1-synthetic"));
  await fs.writeFile(path.join(root, ".docnest/b1-synthetic/legacy-manifest.json"), "unmanaged collision");
  const prior = await read(root);
  await assert.rejects(foundation().stage({ storageRoot: root, projectId: "project" }), { code: "METADATA_COLLISION" });
  assert.deepEqual(await read(root), prior);
  assert.equal((await read(root, ".docnest/b1-synthetic/legacy-manifest.json")).toString(), "unmanaged collision");
});

test("raw restore publication validates matching bytes before creating state", async (t) => {
  const root = await fixture(t, null);
  const { SafeTransactionMetadataStore } = require("../../packages/storage/src/safe-transaction-metadata.cjs");
  const store = new SafeTransactionMetadataStore({ safeFilesystemFactory: nativeFilesystem });
  await assert.rejects(store.publishManifest({ storageRoot: root, projectId: "project",
    manifest: metadata(), manifestBytes: "{}" }), { code: "INVALID_MANIFEST" });
  assert.deepEqual(await fs.readdir(root), []);
});

test("pending cleanup corruption is rejected without dropping evidence", async (t) => {
  const root = await fixture(t);
  await foundation().proposeCleanup({ storageRoot: root, candidate: removal() });
  const directory = path.join(root, ".docnest/b1-synthetic/cleanup");
  const [name] = await fs.readdir(directory);
  await fs.writeFile(path.join(directory, name), "{}");
  await assert.rejects(foundation().pending({ storageRoot: root }), { code: "INVALID_CLEANUP" });
  assert.equal((await fs.readdir(directory)).length, 1);
  assert.equal((await read(root, "Child/index.md")).toString(), "generated");
});
