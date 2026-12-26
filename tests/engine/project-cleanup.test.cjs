/*
 * Purpose: Checks project cleanup behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const { nativeHelperSources } = require("../../packages/platform-macos/src/native-helper-sources.cjs");

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const { SyncProjectStorage } = require("../../packages/storage/src/sync-project-storage.cjs");
const { MacOSSafeFilesystem } = require("../../packages/platform-macos/src/safe-filesystem.cjs");
const { createSafeFilesystemCommandExecutor } = require("../../packages/platform-macos/src/safe-filesystem-command-executor.cjs");
const { createNormalizedPage } = require("../../packages/sync-core/src/normalized-page.cjs");
const { convertPageToCandidate } = require("../../packages/sync-core/src/markdown-converter.cjs");
const { planPageAssets } = require("../../packages/sync-core/src/asset-planner.cjs");
const { createAssetCandidate } = require("../../packages/sync-core/src/asset-candidate.cjs");

let buildDirectory, helperExecutable;
test.before(async () => {
  buildDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-i22-native-"));
  helperExecutable = path.join(buildDirectory, "safe-filesystem");
  execFileSync("/usr/bin/xcrun", ["clang", "-std=c11", "-Wall", "-Wextra", "-Werror", "-Wpedantic", "-Wconversion", "-Wshadow", "-Wformat=2", "-Wstrict-prototypes", "-Wmissing-prototypes", ...nativeHelperSources(path.resolve(__dirname, "../../packages/platform-macos/native/docnest-safe-filesystem.c")), "-o", helperExecutable]);
});
test.after(async () => { await fs.rm(buildDirectory, { recursive: true, force: true }); });

async function fixture(t, options = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "docnest-i22-cleanup-")));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const safeFilesystemFactory = async (rootPath) => {
    const native = new MacOSSafeFilesystem({ rootPath, helperExecutable, executor: createSafeFilesystemCommandExecutor(helperExecutable) });
    return options.wrap ? options.wrap(native) : native;
  };
  const storage = new SyncProjectStorage({ safeFilesystemFactory, ...(options.checkpoint ? { safeCommitCheckpoint: options.checkpoint } : {}) });
  // Explicit cleanup works with no hierarchy discovery or Full reconciliation authority.
  async function seed(pageId) {
    const page = createNormalizedPage({ pageId, title: pageId, blocks: [{ id: `asset-${pageId}`, type: "image", assetReference: { referenceId: `asset-${pageId}`, name: "photo.png" }, caption: [], children: [] }] });
    const targetRelativePath = `${pageId}/index.md`;
    const assetPlan = planPageAssets({ page, pageRelativeMarkdownPath: targetRelativePath });
    const candidate = convertPageToCandidate({ projectId: "root", targetRelativePath, page, referenceContext: { assetTargets: assetPlan.assetTargets } });
    const assetCandidates = assetPlan.assets.map((asset) => createAssetCandidate({ referenceId: asset.referenceId, sourceBlockId: asset.sourceBlockId, targetRelativePath: asset.targetRelativePath, bytes: Buffer.from("generated asset") }));
    assert.equal((await storage.commitBundle({ storageRoot: root, candidate, assetPlan, assetCandidates })).status, "committed");
    return { pageId, markdown: path.join(root, targetRelativePath), asset: path.join(root, assetPlan.assets[0].targetRelativePath), directory: path.join(root, pageId) };
  }
  const cleanup = () => storage.cleanupProject({ storageRoot: root, projectId: "root", rootPageId: "root" });
  return { root, storage, seed, cleanup, safeFilesystemFactory };
}

async function bytes(bundle) { return [await fs.readFile(bundle.markdown), await fs.readFile(bundle.asset)]; }

test("explicit cleanup removes unchanged managed Markdown/assets and empty ancestors, preserving unmanaged content and root", async (t) => {
  const h = await fixture(t);
  const first = await h.seed("a");
  const second = await h.seed("b");
  await fs.writeFile(path.join(h.root, "notes.txt"), "notes");
  await fs.writeFile(path.join(h.root, "user.md"), "user Markdown");
  await fs.writeFile(path.join(second.directory, "neighbor.md"), "user neighbor");
  await fs.mkdir(path.join(second.directory, "nested"));
  await fs.writeFile(path.join(second.directory, "nested/unknown.png"), "user asset");
  await fs.mkdir(path.join(h.root, ".docnest/unknown"));
  await fs.writeFile(path.join(h.root, ".docnest/unknown/private.txt"), "unknown metadata");
  assert.deepEqual(await h.cleanup(), { status: "cleaned", removed: 2, preserved: 0 });
  await assert.rejects(fs.stat(first.directory), { code: "ENOENT" });
  for (const file of [first.markdown, first.asset, second.markdown, second.asset]) await assert.rejects(fs.stat(file), { code: "ENOENT" });
  assert.equal((await fs.stat(h.root)).isDirectory(), true);
  for (const [file, text] of [["notes.txt", "notes"], ["user.md", "user Markdown"], ["b/neighbor.md", "user neighbor"], ["b/nested/unknown.png", "user asset"], [".docnest/unknown/private.txt", "unknown metadata"]]) assert.equal(await fs.readFile(path.join(h.root, file), "utf8"), text);
  assert.deepEqual(await h.cleanup(), { status: "cleaned", removed: 0, preserved: 0 });
});

for (const protection of ["markdown", "asset", "unresolved", "keep_local"]) {
  test(`${protection} protects the complete page bundle`, async (t) => {
    const h = await fixture(t);
    const protectedBundle = await h.seed("protected");
    const unchanged = await h.seed("unchanged");
    if (protection === "markdown" || protection === "asset") await fs.writeFile(protectedBundle[protection], "local edit");
    else {
      const recorded = await h.storage.recordConflict({ storageRoot: h.root, projectId: "root", pageId: protectedBundle.pageId });
      if (protection === "keep_local") await h.storage.keepLocal({ storageRoot: h.root, decision: { projectId: "root", pageId: protectedBundle.pageId, conflict: recorded.conflict } });
    }
    const before = await bytes(protectedBundle);
    assert.deepEqual(await h.cleanup(), { status: "cleaned", removed: 1, preserved: 1 });
    assert.deepEqual(await bytes(protectedBundle), before);
    await assert.rejects(fs.stat(unchanged.markdown), { code: "ENOENT" });
    assert.equal((await h.storage.load({ storageRoot: h.root, projectId: "root", rootPageId: "root" })).pages.length, 1);
  });
}

test("symlinked files and ancestors preserve bundles and cannot touch outside content", async (t) => {
  const h = await fixture(t), outside = await fixture(t);
  const first = await h.seed("linked-file"), second = await h.seed("linked-directory");
  await fs.writeFile(path.join(outside.root, "outside.md"), "outside content");
  await fs.unlink(first.markdown);
  await fs.symlink(path.join(outside.root, "outside.md"), first.markdown);
  await fs.rename(second.directory, path.join(h.root, "saved-bundle"));
  await fs.symlink(outside.root, second.directory);
  assert.deepEqual(await h.cleanup(), { status: "cleaned", removed: 0, preserved: 2 });
  assert.equal(await fs.readFile(path.join(outside.root, "outside.md"), "utf8"), "outside content");
  assert.equal((await fs.lstat(first.markdown)).isSymbolicLink(), true);
  assert.equal((await fs.lstat(second.directory)).isSymbolicLink(), true);
  const native = await h.safeFilesystemFactory(h.root);
  await assert.rejects(native.removeEmptyDirectory("linked-directory"), { code: "PATH_UNSAFE" });
  await assert.rejects(native.removeEmptyDirectory("linked-directory/child"));
  await assert.rejects(native.removeEmptyDirectory("."), { code: "INVALID_ARGUMENT" });
  await assert.rejects(native.removeEmptyDirectory("../outside"), { code: "INVALID_ARGUMENT" });
});

test("partial operational failure keeps committed progress and can safely retry", async (t) => {
  let fail = false;
  const h = await fixture(t, { wrap(native) {
    return new Proxy(native, { get(target, key) {
      if (key === "inspectEntry") return async (relative) => {
        if (fail && relative === "b/index.md") throw Object.assign(new Error("storage failure"), { code: "OPERATION_FAILED" });
        return native.inspectEntry(relative);
      };
      const value = target[key];
      return typeof value === "function" ? value.bind(target) : value;
    } });
  } });
  const first = await h.seed("a"), second = await h.seed("b");
  fail = true;
  await assert.rejects(h.cleanup(), { code: "OPERATION_FAILED" });
  await assert.rejects(fs.stat(first.markdown), { code: "ENOENT" });
  assert.equal((await fs.stat(second.markdown)).isFile(), true);
  fail = false;
  assert.deepEqual(await h.cleanup(), { status: "cleaned", removed: 1, preserved: 0 });
  assert.equal((await h.storage.load({ storageRoot: h.root, projectId: "root", rootPageId: "root" })).pages.length, 0);
});


test("interrupted explicit cleanup recovers from its own authority and safely retries", async (t) => {
  let interrupted = false;
  const h = await fixture(t, { checkpoint: async (name, context) => {
    if (!interrupted && name === "after_managed_mutation" && context.operation === "project_cleanup") {
      interrupted = true;
      throw new Error("simulated interruption");
    }
  } });
  const bundle = await h.seed("a");
  await assert.rejects(h.cleanup(), /simulated interruption/);
  const reconstructed = new SyncProjectStorage({ safeFilesystemFactory: h.safeFilesystemFactory });
  const result = await reconstructed.cleanupProject({ storageRoot: h.root, projectId: "root", rootPageId: "root" });
  assert.equal(result.status, "cleaned");
  await assert.rejects(fs.stat(bundle.markdown), { code: "ENOENT" });
  await assert.rejects(fs.stat(bundle.asset), { code: "ENOENT" });
  assert.equal((await reconstructed.load({ storageRoot: h.root, projectId: "root", rootPageId: "root" })).pages.length, 0);
});

test("cleanup checks later bundles freshly while holding the run/project locks", async t => {
  let editLater = false, edited = false, second;
  const h = await fixture(t, { checkpoint: async (name, context) => {
    if (editLater && !edited && name === "after_managed_intent_publication" && context.operation === "project_cleanup") {
      edited = true;
      await fs.writeFile(second.markdown, "synthetic local edit during cleanup");
    }
  } });
  const first = await h.seed("a"); second = await h.seed("b"); const third = await h.seed("c");
  editLater = true;
  assert.deepEqual(await h.cleanup(), { status: "cleaned", removed: 2, preserved: 1 });
  assert.equal(await fs.readFile(second.markdown, "utf8"), "synthetic local edit during cleanup");
  assert.equal(await fs.readFile(second.asset, "utf8"), "generated asset");
  for (const page of [first, third]) await assert.rejects(fs.stat(page.markdown), { code: "ENOENT" });
});

test("cleanup recovers a later interrupted transaction after earlier pages committed", async t => {
  let active = false, intents = 0;
  const h = await fixture(t, { checkpoint: async (name, context) => {
    if (active && name === "after_managed_intent_publication" && context.operation === "project_cleanup" && ++intents === 2) throw new Error("synthetic second-page crash");
  } });
  const pages = [await h.seed("a"), await h.seed("b"), await h.seed("c")];
  active = true;
  await assert.rejects(h.cleanup(), /second-page crash/);
  await assert.rejects(fs.stat(pages[0].markdown), { code: "ENOENT" });
  assert.equal((await fs.stat(pages[1].markdown)).isFile(), true);
  const restarted = new SyncProjectStorage({ safeFilesystemFactory: h.safeFilesystemFactory });
  assert.equal((await restarted.cleanupProject({ storageRoot: h.root, projectId: "root", rootPageId: "root" })).status, "cleaned");
  for (const page of pages) {
    await assert.rejects(fs.stat(page.markdown), { code: "ENOENT" });
    await assert.rejects(fs.stat(page.asset), { code: "ENOENT" });
  }
});

test("cleanup still rejects corrupt pre-existing transaction history before removing any bundle", async t => {
  const h = await fixture(t), pages = [await h.seed("a"), await h.seed("b")];
  const before = await fs.readFile(path.join(h.root, ".docnest/manifest.json"));
  const directory = path.join(h.root, ".docnest/transactions");
  const [transaction] = await fs.readdir(directory);
  await fs.writeFile(path.join(directory, transaction, "unexpected.txt"), "synthetic invalid journal");
  await assert.rejects(h.cleanup(), { code: "INVALID_TRANSACTION" });
  assert.deepEqual(await fs.readFile(path.join(h.root, ".docnest/manifest.json")), before);
  for (const page of pages) assert.equal((await fs.stat(page.markdown)).isFile(), true);
});

test("targeted cleanup manifest lookup validates the full current record chain", async t => {
  const h = await fixture(t), pages = [await h.seed("a"), await h.seed("b")];
  const metadata = h.storage.committer.safeManagedMutationCommitter.metadata;
  const publish = metadata.publishManifest.bind(metadata);
  metadata.publishManifest = async input => {
    const result = await publish(input);
    await fs.writeFile(path.join(h.root, metadata.transactionDirectory(input.transactionId), "9999-manifest_advanced.json"), "{}");
    return result;
  };
  await assert.rejects(h.cleanup(), { code: "INVALID_TRANSACTION" });
  assert.equal((await fs.stat(pages[1].markdown)).isFile(), true, "do not proceed to another page after uncertainty");
  assert.equal((await fs.stat(pages[1].asset)).isFile(), true);
});

test("cleanup retains checked source identity when a file is replaced after preflight", async t => {
  let active = false, replaced = false, first;
  const h = await fixture(t, { checkpoint: async (name, context) => {
    if (active && !replaced && name === "before_managed_mutation" && context.operation === "project_cleanup") {
      replaced = true;
      const bytes = await fs.readFile(first.markdown);
      await fs.rename(first.markdown, first.markdown + ".original");
      await fs.writeFile(first.markdown, bytes);
    }
  } });
  first = await h.seed("a"); const second = await h.seed("b"); active = true;
  await assert.rejects(h.cleanup(), { code: "RECOVERY_REQUIRED" });
  assert.equal((await fs.stat(first.markdown)).isFile(), true);
  assert.deepEqual(await fs.readFile(first.markdown), await fs.readFile(first.markdown + ".original"));
  assert.equal((await fs.stat(second.markdown)).isFile(), true);
});
