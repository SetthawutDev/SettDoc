/*
 * Purpose: Checks desktop project removal behavior with isolated fixtures and controlled external boundaries.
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
const { createDesktopSyncCoordinator } = require("../../apps/desktop/main/src/sync-coordinator.cjs");
const { createSyncRuntime } = require("../../apps/desktop/main/src/sync-runtime.cjs");
const { LatestRunRepository } = require("../../packages/storage/src/latest-run-repository.cjs");
const { SettingsRepository } = require("../../packages/storage/src/settings-repository.cjs");
const { SyncProjectStorage } = require("../../packages/storage/src/sync-project-storage.cjs");
const { MacOSSafeFilesystem } = require("../../packages/platform-macos/src/safe-filesystem.cjs");
const { createSafeFilesystemCommandExecutor } = require("../../packages/platform-macos/src/safe-filesystem-command-executor.cjs");
const { createNormalizedPage } = require("../../packages/sync-core/src/normalized-page.cjs");
const { convertPageToCandidate } = require("../../packages/sync-core/src/markdown-converter.cjs");
const { planPageAssets } = require("../../packages/sync-core/src/asset-planner.cjs");
const { validateProjectDetailsCommand } = require("../../packages/shared-contracts/src/desktop-project-details.cjs");

function deferred() { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; }
let build, helperExecutable;
test.before(async () => {
  build = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-i22-integration-native-"));
  helperExecutable = path.join(build, "safe-filesystem");
  execFileSync("/usr/bin/xcrun", ["clang", "-std=c11", ...nativeHelperSources(path.resolve(__dirname, "../../packages/platform-macos/native/docnest-safe-filesystem.c")), "-o", helperExecutable]);
});
test.after(async () => { await fs.rm(build, { recursive: true, force: true }); });

async function fixture(t) {
  const mainFolder = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "docnest-i22-integration-")));
  t.after(() => fs.rm(mainFolder, { recursive: true, force: true }));
  const stateDirectory = path.join(mainFolder, "state"), storageRoot = path.join(mainFolder, "Project");
  await fs.mkdir(storageRoot);
  const repository = new SettingsRepository({ stateDirectory });
  await repository.setMainFolder(mainFolder);
  await repository.addProject({ rootPageId: "root", rootPageUrl: "https://www.notion.so/root", displayTitle: "Real Project", relativeMirrorFolder: "Project", paused: false });
  const safeFilesystemFactory = async (rootPath) => new MacOSSafeFilesystem({ rootPath, helperExecutable, executor: createSafeFilesystemCommandExecutor(helperExecutable) });
  const storage = new SyncProjectStorage({ safeFilesystemFactory });
  const page = createNormalizedPage({ pageId: "root", title: "Real", blocks: [] });
  await storage.commitBundle({ storageRoot, candidate: convertPageToCandidate({ projectId: "root", targetRelativePath: "index.md", page }), assetPlan: planPageAssets({ page, pageRelativeMarkdownPath: "index.md" }), assetCandidates: [] });
  let failCleanup = false;
  const nativeRuntime = createSyncRuntime({ notionAuthoritative: false, // Explicit V1 compatibility fixture until R05.
 stateDirectory, repository, safeFilesystemFactory,
    credentialStore: { readToken: async () => { throw new Error("removal must not require credentials"); } },
    fetchImpl: async () => { throw new Error("removal must not access Notion"); },
  });
  const calls = [];
  const runtime = { ...nativeRuntime,
    runProject: async (input) => { calls.push(input); return { mode: input.mode, outcome: "success", removalCandidates: [] }; },
    cleanupProject: async (key) => {
      if (failCleanup) throw new Error("raw private storage failure");
      return nativeRuntime.cleanupProject(key);
    },
  };
  const coordinator = createDesktopSyncCoordinator({ stateDirectory, repository, runtime });
  const handlers = new Map(), source = path.resolve(__dirname, "../../apps/desktop/main/src/project-details-ipc.cjs"), module = { exports: {} };
  const localRequire = createRequire(source);
  vm.runInNewContext(syncFs.readFileSync(source, "utf8"), { module, require: (name) => name === "electron" ? {
    app: { getPath: () => stateDirectory }, clipboard: {}, shell: {}, ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
  } : name.endsWith("/settings-repository.cjs") ? { SettingsRepository: class { constructor() { return repository; } } } : localRequire(name) });
  module.exports.registerProjectDetailsIpc({ syncCoordinator: coordinator, runtime });
  return { mainFolder, storageRoot, storage, repository, runtime, nativeRuntime, coordinator, calls,
    perform: (type) => handlers.get("docnest:project-details:perform")(null, "root", { type }),
    rawPerform: (command) => handlers.get("docnest:project-details:perform")(null, "root", command),
    fail: () => { failCleanup = true; }, restore: () => { failCleanup = false; },
  };
}

for (const choice of ["removeProjectKeepLocal", "removeProjectDeleteManaged"]) {
  test(`${choice} cancels active sync, waits, blocks new/retry/automatic work, and unregisters only after completion`, async (t) => {
    const h = await fixture(t), started = deferred(), finished = deferred(), cleaning = deferred(), allowCleanup = deferred();
    h.runtime.runProject = async (input) => {
      h.calls.push(input); started.resolve();
      await finished.promise;
      await fs.writeFile(path.join(h.storageRoot, "active-run-note.txt"), "last active write");
      return { mode: input.mode, outcome: "canceled", removalCandidates: [] };
    };
    const originalCleanup = h.runtime.cleanupProject;
    h.runtime.cleanupProject = async (key) => { cleaning.resolve(); await allowCleanup.promise; return originalCleanup(key); };
    const run = h.coordinator.runProject({ projectKey: "root", mode: "full" });
    await started.promise;
    const manifestBefore = await fs.readFile(path.join(h.storageRoot, ".docnest/manifest.json"));
    const localBefore = await fs.readFile(path.join(h.storageRoot, "index.md"));
    const removal = h.perform(choice);
    // The barrier is installed before the first awaited registry operation.
    await assert.rejects(h.coordinator.runProject({ projectKey: "root", mode: "full" }), { code: "PROJECT_REMOVING" });
    await assert.rejects(h.coordinator.retryProject("root"), { code: "PROJECT_REMOVING" });
    while (!h.calls[0].signal.aborted) await new Promise((resolve) => setImmediate(resolve));
    assert.notEqual(await h.repository.getProject("root"), null);
    assert.equal((await h.repository.getProject("root")).paused, true);
    await h.coordinator.evaluate();
    assert.equal(h.calls.length, 1);
    assert.equal((await fs.stat(path.join(h.storageRoot, "index.md"))).isFile(), true);
    finished.resolve();
    await run;
    if (choice === "removeProjectDeleteManaged") {
      await cleaning.promise;
      assert.notEqual(await h.repository.getProject("root"), null);
      await assert.rejects(h.coordinator.runProject({ projectKey: "root", mode: "full" }), { code: "PROJECT_REMOVING" });
      allowCleanup.resolve();
    }
    const result = await removal;
    assert.equal(result.status, "removed");
    assert.equal(await h.repository.getProject("root"), null);
    assert.equal((await new LatestRunRepository({ stateDirectory: h.repository.stateDirectory }).load()).runs.length, 0);
    assert.equal(h.coordinator.getProjectState("root").latestResult, null);
    assert.equal(await fs.readFile(path.join(h.storageRoot, "active-run-note.txt"), "utf8"), "last active write");
    if (choice === "removeProjectKeepLocal") {
      assert.deepEqual(await fs.readFile(path.join(h.storageRoot, "index.md")), localBefore);
      assert.deepEqual(await fs.readFile(path.join(h.storageRoot, ".docnest/manifest.json")), manifestBefore);
    } else await assert.rejects(fs.stat(path.join(h.storageRoot, "index.md")), { code: "ENOENT" });
    await assert.rejects(h.coordinator.runProject({ projectKey: "root", mode: "full" }), { code: "PROJECT_NOT_FOUND" });
  });
}

test("protected content is retained and still counts as successful removal", async (t) => {
  const h = await fixture(t);
  await fs.writeFile(path.join(h.storageRoot, "index.md"), "local edit");
  const result = await h.perform("removeProjectDeleteManaged");
  assert.equal(result.status, "removed");
  assert.equal(await h.repository.getProject("root"), null);
  assert.equal(await fs.readFile(path.join(h.storageRoot, "index.md"), "utf8"), "local edit");
  assert.deepEqual(Object.keys(result).sort(), ["localFiles", "status"]);
});

for (const paused of [false, true]) {
  test(`cleanup failure keeps registration and restores previous pause=${paused} and usable barriers`, async (t) => {
    const h = await fixture(t);
    await h.repository.setProjectPause("root", paused);
    h.fail();
    const result = await h.perform("removeProjectDeleteManaged");
    assert.equal(JSON.stringify(result), '{"status":"failed"}');
    assert.equal((await h.repository.getProject("root")).paused, paused);
    await h.coordinator.runProject({ projectKey: "root", mode: "incremental" });
    assert.equal(h.calls.length, 1);
    await h.nativeRuntime.getConflictSnapshot("root");
    h.restore();
    assert.equal((await h.perform("removeProjectDeleteManaged")).status, "removed");
  });
}

test("runtime barrier waits for a pending conflict resolution and blocks all additional project operations", async (t) => {
  const h = await fixture(t), waiting = deferred(), release = deferred();
  await fs.writeFile(path.join(h.storageRoot, "index.md"), "local edit");
  await h.storage.recordConflict({ storageRoot: h.storageRoot, projectId: "root", pageId: "root" });
  // Hold inside project storage preparation, after the operation has been admitted.
  const originalGet = h.repository.getProject.bind(h.repository);
  let hold = false;
  h.repository.getProject = async (key) => { if (hold) { waiting.resolve(); await release.promise; } return originalGet(key); };
  const snapshot = await h.nativeRuntime.getConflictSnapshot("root");
  hold = true;
  const resolution = h.nativeRuntime.resolveConflict({ projectKey: "root", descriptor: snapshot.descriptor, action: "keep_local" });
  await waiting.promise;
  await assert.rejects(h.nativeRuntime.cleanupProject("root"), { code: "PROJECT_NOT_QUIESCENT" });
  const barrier = h.nativeRuntime.beginProjectRemoval("root");
  await assert.rejects(h.nativeRuntime.cleanupProject("root"), { code: "PROJECT_NOT_QUIESCENT" });
  await assert.rejects(h.nativeRuntime.resolveConflict({ projectKey: "root", descriptor: snapshot.descriptor, action: "later" }), { code: "PROJECT_REMOVING" });
  await assert.rejects(h.nativeRuntime.runProject({ projectKey: "root", mode: "full" }), { code: "PROJECT_REMOVING" });
  let drained = false;
  const drain = barrier.wait().then(() => { drained = true; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(drained, false);
  release.resolve(); hold = false;
  assert.equal((await resolution).status, "completed");
  await drain;
  barrier.release();
  assert.equal(await h.nativeRuntime.getConflictSnapshot("root"), null);
});

test("removal commands have exact shapes and renderer paths cannot reach cleanup", async (t) => {
  const h = await fixture(t);
  for (const type of ["removeProjectKeepLocal", "removeProjectDeleteManaged"]) {
    assert.deepEqual(validateProjectDetailsCommand({ type }), { type });
    for (const extra of ["path", "storageRoot", "nodeKey", "candidate"]) {
      await assert.rejects(h.rawPerform({ type, [extra]: "/arbitrary" }), TypeError);
    }
  }
  await assert.rejects(h.rawPerform({ type: "deleteFolder" }), TypeError);
  assert.notEqual(await h.repository.getProject("root"), null);
});


test("unregister failure after completed cleanup keeps configuration, restores pause, and retries without claiming files were untouched", async (t) => {
  const h = await fixture(t);
  const removeProject = h.repository.removeProject.bind(h.repository);
  h.repository.removeProject = async () => { throw new Error("registry write failed"); };
  assert.equal((await h.perform("removeProjectDeleteManaged")).status, "failed");
  assert.equal((await h.repository.getProject("root")).paused, false);
  await assert.rejects(fs.stat(path.join(h.storageRoot, "index.md")), { code: "ENOENT" });
  h.repository.removeProject = removeProject;
  assert.equal((await h.perform("removeProjectDeleteManaged")).status, "removed");
  assert.equal(await h.repository.getProject("root"), null);
});
