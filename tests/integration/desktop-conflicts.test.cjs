/*
 * Purpose: Checks desktop conflicts behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const { nativeHelperSources } = require("../../packages/platform-macos/src/native-helper-sources.cjs");

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const syncFs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const vm = require("node:vm");
const { execFileSync } = require("node:child_process");
const { createRequire } = require("node:module");
const { createSyncRuntime } = require("../../apps/desktop/main/src/sync-runtime.cjs");
const { validateConflictCommand } = require("../../apps/desktop/main/src/legacy-conflict-command.cjs");
const { SyncProjectStorage } = require("../../packages/storage/src/sync-project-storage.cjs");
const { MacOSSafeFilesystem } = require("../../packages/platform-macos/src/safe-filesystem.cjs");
const { createSafeFilesystemCommandExecutor } = require("../../packages/platform-macos/src/safe-filesystem-command-executor.cjs");
const { createNormalizedPage } = require("../../packages/sync-core/src/normalized-page.cjs");
const { convertPageToCandidate } = require("../../packages/sync-core/src/markdown-converter.cjs");
const { createAssetCandidate } = require("../../packages/sync-core/src/asset-candidate.cjs");
const { planPageAssets } = require("../../packages/sync-core/src/asset-planner.cjs");

let buildDirectory, helperExecutable;
test.before(async () => {
  buildDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-i21-native-"));
  helperExecutable = path.join(buildDirectory, "safe-filesystem");
  execFileSync("/usr/bin/xcrun", ["clang", "-std=c11", ...nativeHelperSources(path.resolve(__dirname, "../../packages/platform-macos/native/docnest-safe-filesystem.c")), "-o", helperExecutable]);
});
test.after(async () => { await fs.rm(buildDirectory, { recursive: true, force: true }); });

async function fixture(t, withAssets = false) {
  const mainFolder = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "docnest-i21-")));
  t.after(() => fs.rm(mainFolder, { recursive: true, force: true }));
  const storageRoot = path.join(mainFolder, "Project");
  await fs.mkdir(storageRoot);
  const safeFilesystemFactory = async (rootPath) => new MacOSSafeFilesystem({ rootPath, helperExecutable, executor: createSafeFilesystemCommandExecutor(helperExecutable) });
  const storage = new SyncProjectStorage({ safeFilesystemFactory });
  for (const [pageId, targetRelativePath] of [["z-page", "Z/index.md"], ["a-page", "A/index.md"]]) {
    const page = createNormalizedPage({ pageId, title: "Remote", blocks: withAssets ? [{ id: "asset-one", type: "image", assetReference: { referenceId: "asset-one", name: "asset.png" }, caption: [], children: [] }] : [] });
    const candidate = convertPageToCandidate({ projectId: "root", targetRelativePath, page });
    const assetPlan = planPageAssets({ page, pageRelativeMarkdownPath: targetRelativePath });
    const assetCandidates = assetPlan.assets.map((asset) => createAssetCandidate({ referenceId: asset.referenceId, sourceBlockId: asset.sourceBlockId, targetRelativePath: asset.targetRelativePath, bytes: Buffer.from("managed asset") }));
    assert.equal((await storage.commitBundle({ storageRoot, candidate, assetPlan, assetCandidates })).status, "committed");
    await fs.writeFile(path.join(storageRoot, targetRelativePath), "local edit");
    if (withAssets) for (const asset of assetPlan.assets) await fs.writeFile(path.join(storageRoot, asset.targetRelativePath), "local asset edit");
    await storage.recordConflict({ storageRoot, projectId: "root", pageId });
  }
  const project = { rootPageId: "root", displayTitle: "Real Project", relativeMirrorFolder: "Project" };
  let failed = false, held;
  const calls = [];
  const runtime = createSyncRuntime({ notionAuthoritative: false, // Explicit V1 compatibility fixture until R05.

    stateDirectory: mainFolder, safeFilesystemFactory,
    repository: { getProject: async (key) => key === "root" ? project : null, load: async () => ({ mainFolder, connection: { status: "connected" } }) },
    credentialStore: { readToken: async () => "private-test-token" },
    fetchImpl: async (url) => {
      calls.push(url);
      if (held) await held;
      if (failed) throw new Error("private-test-token raw error");
      if (url.includes("/blocks/")) return { ok: true, json: async () => ({ results: [], has_more: false }) };
      const id = url.split("/").at(-1);
      return { ok: true, json: async () => ({ object: "page", id, last_edited_time: "2026-10-01T00:00:00.000Z", properties: { title: { type: "title", title: [{ plain_text: "Remote", type: "text", text: { content: "Remote" } }] } } }) };
    },
  });
  return { runtime, storage, storageRoot, calls, fail: () => { failed = true; }, hold: (promise) => { held = promise; } };
}

const command = (snapshot, action) => ({ projectKey: "root", descriptor: snapshot.descriptor, action });

test("committed conflicts expose safe data in path order; Keep Local preserves bytes and leaves next actionable", async (t) => {
  const { runtime, storageRoot, calls } = await fixture(t);
  const first = await runtime.getConflictSnapshot("root");
  assert.deepEqual(Object.keys(first).sort(), ["descriptor", "fileName", "localPath", "projectName"]);
  assert.equal(first.projectName, "Real Project");
  assert.equal(first.fileName, "index.md");
  assert.equal(first.localPath, path.join(storageRoot, "A/index.md"));
  assert.deepEqual(await runtime.resolveConflict(command(first, "keep_local")), { status: "completed" });
  assert.equal(await fs.readFile(first.localPath, "utf8"), "local edit");
  assert.equal(calls.length, 0);
  const second = await runtime.getConflictSnapshot("root");
  assert.equal(second.localPath, path.join(storageRoot, "Z/index.md"));
  assert.equal(await runtime.hasUnresolvedConflict("root"), true);
  assert.deepEqual(await runtime.resolveConflict(command(first, "replace_latest")), { status: "stale" });
  assert.deepEqual(await runtime.resolveConflict(command(second, "keep_local")), { status: "completed" });
  assert.equal(await runtime.getConflictSnapshot("root"), null);
  assert.equal(await runtime.hasUnresolvedConflict("root"), false);
});

test("Later is observation-only and safe replacement failure preserves local content", async (t) => {
  const { runtime, storageRoot, fail } = await fixture(t);
  const first = await runtime.getConflictSnapshot("root");
  const before = await fs.readFile(path.join(storageRoot, ".docnest/manifest.json"));
  assert.deepEqual(await runtime.resolveConflict(command(first, "later")), { status: "completed" });
  assert.deepEqual(await fs.readFile(path.join(storageRoot, ".docnest/manifest.json")), before);
  fail();
  assert.deepEqual(await runtime.resolveConflict(command(first, "replace_latest")), { status: "unavailable" });
  assert.equal(await fs.readFile(first.localPath, "utf8"), "local edit");
  assert.equal((await runtime.getConflictSnapshot("root")).descriptor, first.descriptor);
});

test("replacement uses real resolver; duplicate commands and changed local evidence stay safe", async (t) => {
  const { runtime, calls, hold } = await fixture(t);
  const first = await runtime.getConflictSnapshot("root");
  let release;
  hold(new Promise((resolve) => { release = resolve; }));
  const replacing = runtime.resolveConflict(command(first, "replace_latest"));
  assert.deepEqual(await runtime.resolveConflict(command(first, "replace_latest")), { status: "unavailable" });
  release();
  assert.deepEqual(await replacing, { status: "completed" });
  assert.ok(calls.length >= 4);
  assert.notEqual(await fs.readFile(first.localPath, "utf8"), "local edit");
  const next = await runtime.getConflictSnapshot("root");
  await fs.writeFile(next.localPath, "new local edit");
  assert.deepEqual(await runtime.resolveConflict(command(next, "replace_latest")), { status: "stale" });
  assert.equal(await fs.readFile(next.localPath, "utf8"), "new local edit");
});


test("contract rejects unsupported commands, arbitrary paths and malformed descriptors", () => {
  const valid = { projectKey: "root", descriptor: "00000000-0000-4000-8000-000000000000", action: "later" };
  assert.deepEqual(validateConflictCommand(valid), valid);
  for (const bad of [null, {}, { ...valid, action: "delete" }, { ...valid, storageRoot: "/tmp" }, { ...valid, localPath: "/tmp" }, { ...valid, descriptor: "page-id" }, { ...valid, projectKey: "" }]) assert.throws(() => validateConflictCommand(bad), TypeError);
});

test("V2 preload and main no longer expose interactive conflict IPC", () => {
  let exposed;
  vm.runInNewContext(syncFs.readFileSync(path.resolve(__dirname, "../../apps/desktop/preload/src/preload.cjs"), "utf8"), { require: () => ({ contextBridge: { exposeInMainWorld: (_key, api) => { exposed = api; } }, ipcRenderer: { invoke: () => {} } }) });
  assert.equal(exposed.conflicts, undefined);
  const main = syncFs.readFileSync(path.resolve(__dirname, "../../apps/desktop/main/src/main.cjs"), "utf8");
  assert.doesNotMatch(main, /registerConflictsIpc|conflicts-ipc/);
});


test("Keep Local preserves managed asset edits and a stale manifest decision cannot replace", async (t) => {
  const { runtime, storage, storageRoot } = await fixture(t, true);
  const first = await runtime.getConflictSnapshot("root");
  const before = await storage.load({ storageRoot, projectId: "root", rootPageId: "root" });
  const entry = before.pages.find((item) => item.entry.pageId === "a-page").entry;
  const assetPath = path.join(storageRoot, entry.assets[0].targetRelativePath);
  await storage.keepLocal({ storageRoot, decision: { projectId: "root", pageId: entry.pageId, conflict: entry.conflict } });
  assert.deepEqual(await runtime.resolveConflict(command(first, "replace_latest")), { status: "stale" });
  assert.equal(await fs.readFile(assetPath, "utf8"), "local asset edit");
  const next = await runtime.getConflictSnapshot("root");
  assert.deepEqual(await runtime.resolveConflict(command(next, "keep_local")), { status: "completed" });
  for (const item of before.pages) {
    assert.equal(await fs.readFile(path.join(storageRoot, item.entry.assets[0].targetRelativePath), "utf8"), "local asset edit");
    assert.equal(await fs.readFile(path.join(storageRoot, item.entry.targetRelativePath), "utf8"), "local edit");
  }
});
