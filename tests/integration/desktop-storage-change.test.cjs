/*
 * Purpose: Checks desktop storage change behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const { nativeHelperSources } = require("../../packages/platform-macos/src/native-helper-sources.cjs");

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { SettingsRepository } = require("../../packages/storage/src/settings-repository.cjs");
const { createStorageChangeService } = require("../../apps/desktop/main/src/storage-change.cjs");
const { createSyncRuntime } = require("../../apps/desktop/main/src/sync-runtime.cjs");
const { createDesktopSyncCoordinator } = require("../../apps/desktop/main/src/sync-coordinator.cjs");
const { validateStorageChangeCommand } = require("../../packages/shared-contracts/src/desktop-storage-change.cjs");
const { MacOSSafeFilesystem } = require("../../packages/platform-macos/src/safe-filesystem.cjs");
const { createSafeFilesystemCommandExecutor } = require("../../packages/platform-macos/src/safe-filesystem-command-executor.cjs");
async function fixture(t, options = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "docnest-storage-")));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const old = path.join(root, "old"), destination = path.join(root, "new");
  await fs.mkdir(old); await fs.mkdir(destination);
  const repository = new SettingsRepository({ stateDirectory: path.join(root, "state") });
  await repository.setMainFolder(old);
  for (const id of ["one", "two"]) {
    await repository.addProject({ rootPageId: id, rootPageUrl: `https://notion.so/${id}`, displayTitle: id, relativeMirrorFolder: `${id}_notion-mirror`, paused: id === "two" });
    const folder = path.join(old, `${id}_notion-mirror`);
    await fs.mkdir(path.join(folder, ".docnest"), { recursive: true });
    await fs.writeFile(path.join(folder, "managed.md"), "managed");
    await fs.writeFile(path.join(folder, "modified.md"), "user edits");
    await fs.mkdir(path.join(folder, "user"));
    await fs.writeFile(path.join(folder, "user", "notes.txt"), "unmanaged");
    await fs.writeFile(path.join(folder, ".docnest", "state.json"), "protected conflict state");
  }
  const helper = path.join(root, "helper");
  await promisify(execFile)("/usr/bin/xcrun", ["clang", "-std=c11", "-Wall", "-Wextra", "-Werror", ...nativeHelperSources("packages/platform-macos/native/docnest-safe-filesystem.c"), "-o", helper]);
  const calls = [];
  const coordinator = { withStorageChange: (operation) => operation(), runProject: (input) => { calls.push(input); return Promise.reject(new Error("Later sync failure")); } };
  let selected = destination;
  let moves = 0;
  const service = createStorageChangeService({ repository, syncCoordinator: coordinator,
    pickFolder: async () => selected,
    createFilesystem: async (rootPath) => {
      const safe = new MacOSSafeFilesystem({ rootPath, helperExecutable: helper, executor: createSafeFilesystemCommandExecutor(helper) });
      return { async moveExclusive(from, to) {
        moves++;
        if (options.failSecond && moves === 2) throw new Error("Injected failure");
        const result = await safe.moveExclusive(from, to);
        if (options.failAfterApplied && moves === 1) throw Object.assign(new Error("Durability failure"), { mutationState: "applied" });
        return result;
      } };
    },
  });
  return { root, old, destination, repository, service, calls, select: (value) => { selected = value; } };
}
test("exact storage commands reject renderer paths and additional keys", () => {
  for (const type of ["selectCandidate", "cancel", "moveExistingMirrors", "createFreshMirrors"]) {
    assert.equal(validateStorageChangeCommand({ type }).type, type);
    assert.throws(() => validateStorageChangeCommand({ type, path: "/tmp" }));
  }
  for (const input of [null, [], { type: "unknown" }, { type: "cancel", [Symbol()]: 1 }]) assert.throws(() => validateStorageChangeCommand(input));
});
test("cancel, invalid, unwritable, related and canonical current selections preserve storage", async (t) => {
  const f = await fixture(t);
  for (const candidate of [null, f.old, f.root, path.join(f.old, "one_notion-mirror"), path.join(f.root, "missing")]) {
    f.select(candidate); await f.service.perform({ type: "selectCandidate" });
    assert.equal((await f.repository.load()).mainFolder, f.old);
  }
  await fs.chmod(f.destination, 0o555);
  f.select(f.destination);
  assert.equal((await f.service.perform({ type: "selectCandidate" })).phase, "invalidDestination");
  await fs.chmod(f.destination, 0o755);
  const alias = path.join(f.root, "alias"); await fs.symlink(f.old, alias);
  f.select(alias);
  assert.equal((await f.service.perform({ type: "selectCandidate" })).phase, "invalidDestination");
});
test("candidate is staged only; cancel clears it", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.service.perform({ type: "selectCandidate" })).phase, "choice");
  assert.equal((await f.repository.load()).mainFolder, f.old);
  await f.service.perform({ type: "cancel" });
  assert.equal(await f.service.getSnapshot(), null);
  assert.equal((await f.repository.load()).mainFolder, f.old);
});
test("native exclusive moves preserve all directory content and folder names", async (t) => {
  const f = await fixture(t); const before = await f.repository.load();
  await f.service.perform({ type: "selectCandidate" });
  assert.equal((await f.service.perform({ type: "moveExistingMirrors" })).phase, "moved");
  const after = await f.repository.load(); assert.equal(after.mainFolder, f.destination); assert.deepEqual(after.projects, before.projects);
  for (const project of after.projects) {
    const folder = path.join(f.destination, project.relativeMirrorFolder);
    for (const [name, expected] of [["managed.md", "managed"], ["modified.md", "user edits"], ["user/notes.txt", "unmanaged"], [".docnest/state.json", "protected conflict state"]]) assert.equal(await fs.readFile(path.join(folder, name), "utf8"), expected);
    await assert.rejects(fs.stat(path.join(f.old, project.relativeMirrorFolder)), { code: "ENOENT" });
  }
  assert.equal(f.calls.length, 0);
});
for (const action of ["moveExistingMirrors", "createFreshMirrors"]) test(`${action} rejects occupied target without merging or overwriting`, async (t) => {
  const f = await fixture(t); await fs.writeFile(path.join(f.destination, "two_notion-mirror"), "unrelated");
  await f.service.perform({ type: "selectCandidate" });
  assert.equal((await f.service.perform({ type: action })).phase, "failure");
  assert.equal((await f.repository.load()).mainFolder, f.old);
  assert.equal(await fs.readFile(path.join(f.old, "one_notion-mirror/modified.md"), "utf8"), "user edits");
  assert.equal(await fs.readFile(path.join(f.destination, "two_notion-mirror"), "utf8"), "unrelated");
});
for (const failure of ["failSecond", "failAfterApplied", "commitFailure"]) test(`${failure} compensates moves and retains configuration`, async (t) => {
  const f = await fixture(t, { [failure]: true });
  if (failure === "commitFailure") f.repository.setMainFolder = async () => { throw new Error("Commit failed"); };
  await f.service.perform({ type: "selectCandidate" });
  assert.equal((await f.service.perform({ type: "moveExistingMirrors" })).phase, "failure");
  assert.equal((await f.repository.load()).mainFolder, f.old);
  for (const id of ["one", "two"]) assert.equal(await fs.readFile(path.join(f.old, `${id}_notion-mirror/modified.md`), "utf8"), "user edits");
  assert.deepEqual(await fs.readdir(f.destination), []);
});
test("fresh commits once, preserves old files, starts one Full per project, retains commit after sync failure", async (t) => {
  const f = await fixture(t); await f.service.perform({ type: "selectCandidate" });
  const first = f.service.perform({ type: "createFreshMirrors" });
  assert.equal(f.service.perform({ type: "createFreshMirrors" }), first);
  assert.equal(f.service.perform({ type: "moveExistingMirrors" }), first);
  assert.equal((await first).phase, "createdFresh");
  await f.service.perform({ type: "createFreshMirrors" });
  assert.deepEqual(f.calls, [{ projectKey: "one", mode: "full" }, { projectKey: "two", mode: "full" }]);
  assert.equal((await f.repository.load()).mainFolder, f.destination);
  for (const id of ["one", "two"]) assert.equal(await fs.readFile(path.join(f.old, `${id}_notion-mirror/modified.md`), "utf8"), "user edits");
});
test("global barrier cancels/drains runs and conflict writes, blocks manual/retry/automatic/removal, preserves pause states", async (t) => {
  const f = await fixture(t);
  let release; const drain = new Promise((resolve) => { release = resolve; });
  let started; const admitted = new Promise(resolve => { started = resolve; });
  let signal; let barrierReleased = false;
  const runtime = {
    runProject: async (input) => { signal = input.signal; started(); await drain; return { outcome: "canceled" }; },
    getCommittedState: async () => ({}),
    beginStorageChange: () => ({ wait: () => drain, release: () => { barrierReleased = true; } }),
  };
  const coordinator = createDesktopSyncCoordinator({ stateDirectory: path.join(f.root, "state"), repository: f.repository, runtime });
  const active = coordinator.runProject({ projectKey: "one", mode: "full" }); await admitted;
  let entered = false;
  const migration = coordinator.withStorageChange(async () => { entered = true; throw new Error("Migration failed"); });
  await new Promise(setImmediate);
  assert.equal(signal.aborted, true); assert.equal(entered, false);
  await assert.rejects(coordinator.runProject({ projectKey: "two", mode: "full" }), { code: "STORAGE_BUSY" });
  await assert.rejects(coordinator.retryProject("one"), { code: "STORAGE_BUSY" });
  await assert.rejects(coordinator.withProjectRemoval("one", () => {}), { code: "STORAGE_BUSY" });
  await coordinator.evaluate(); assert.equal(entered, false);
  release(); await active; await assert.rejects(migration);
  assert.equal(entered, true); assert.equal(barrierReleased, true);
  assert.equal((await f.repository.load()).globallyPaused, false);
  assert.deepEqual((await f.repository.load()).projects.map((p) => p.paused), [false, true]);
});
test("runtime global gate tracks conflict writes and blocks cleanup and additional work", async () => {
  const runtime = createSyncRuntime({ stateDirectory: "/unused", repository: { getProject: async () => null } });
  const barrier = runtime.beginStorageChange();
  await assert.rejects(runtime.resolveConflict({ projectKey: "one", descriptor: "12345678-1234-4123-8123-123456789abc", action: "keep_local" }), { code: "STORAGE_BUSY" });
  await assert.rejects(runtime.runProject({ projectKey: "one", mode: "full" }), { code: "STORAGE_BUSY" });
  assert.throws(() => runtime.beginProjectRemoval("one"));
  await barrier.wait(); barrier.release();
});
test("runtime storage barrier waits for an already active conflict filesystem operation", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const runtime = createSyncRuntime({ notionAuthoritative: false, stateDirectory: "/unused", repository: { getProject: async () => { await gate; return null; } } });
  const operation = runtime.getConflictSnapshot("one").catch(() => {});
  await new Promise(setImmediate);
  const barrier = runtime.beginStorageChange();
  let drained = false;
  const wait = barrier.wait().then(() => { drained = true; });
  await new Promise(setImmediate); assert.equal(drained, false);
  release(); await operation; await wait; assert.equal(drained, true);
  barrier.release();
});
test("symlink target and unsafe source directories cannot be moved or overwritten", async (t) => {
  const f = await fixture(t);
  await fs.symlink(path.join(f.old, "two_notion-mirror"), path.join(f.destination, "two_notion-mirror"));
  await f.service.perform({ type: "selectCandidate" });
  assert.equal((await f.service.perform({ type: "moveExistingMirrors" })).phase, "failure");
  assert.equal((await f.repository.load()).mainFolder, f.old);
  assert.equal(await fs.readFile(path.join(f.old, "two_notion-mirror/modified.md"), "utf8"), "user edits");
});
test("fresh configuration write failure starts no Full runs", async (t) => {
  const f = await fixture(t);
  await f.service.perform({ type: "selectCandidate" });
  f.repository.setMainFolder = async () => { throw new Error("Commit failed"); };
  assert.equal((await f.service.perform({ type: "createFreshMirrors" })).phase, "failure");
  assert.equal((await f.repository.load()).mainFolder, f.old);
  assert.equal(f.calls.length, 0);
});
test("selected destination is revalidated before migration", async (t) => {
  const f = await fixture(t); await f.service.perform({ type: "selectCandidate" });
  await fs.chmod(f.destination, 0o555);
  assert.equal((await f.service.perform({ type: "moveExistingMirrors" })).phase, "failure");
  assert.equal((await f.repository.load()).mainFolder, f.old);
  await fs.chmod(f.destination, 0o755);
});
test("cross-volume relocation fails before moving any project", async (t) => {
  const f = await fixture(t); await f.service.perform({ type: "selectCandidate" });
  const stat = fs.stat;
  fs.stat = async (entry, ...args) => {
    const result = await stat(entry, ...args);
    if (entry === f.destination) Object.defineProperty(result, "dev", { value: result.dev + 1 });
    return result;
  };
  try {
    assert.equal((await f.service.perform({ type: "moveExistingMirrors" })).phase, "failure");
  } finally { fs.stat = stat; }
  assert.equal((await f.repository.load()).mainFolder, f.old);
  assert.deepEqual(await fs.readdir(f.destination), []);
  assert.equal(await fs.readFile(path.join(f.old, "one_notion-mirror/managed.md"), "utf8"), "managed");
});
test("storage and Settings IPC stage selection, validate exact shapes, and expose dedicated preload API", async (t) => {
  const f = await fixture(t);
  const Module = require("node:module");
  const original = Module._load;
  const handlers = new Map();
  Module._load = function(request, ...args) {
    if (request === "electron") return {
      app: { getPath: () => path.join(f.root, "state"), getVersion: () => "1" },
      clipboard: { writeText() {} },
      ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
    };
    return original.call(this, request, ...args);
  };
  try {
    const { registerStorageChangeIpc } = require("../../apps/desktop/main/src/storage-change-ipc.cjs");
    const { registerSettingsIpc } = require("../../apps/desktop/main/src/settings-ipc.cjs");
    registerStorageChangeIpc({ service: f.service });
    registerSettingsIpc({ storageChange: f.service });
    const result = await handlers.get("docnest:settings:perform")({}, { type: "chooseMainFolder" });
    assert.equal(result.mainFolderPath, f.old);
    assert.equal((await handlers.get("docnest:storage-change:get")()).phase, "choice");
    assert.throws(() => handlers.get("docnest:storage-change:perform")({}, { type: "moveExistingMirrors", path: f.old }));
    await handlers.get("docnest:storage-change:perform")({}, { type: "cancel" });
    assert.equal(await handlers.get("docnest:storage-change:get")(), null);
    await assert.rejects(handlers.get("docnest:settings:perform")({}, { type: "chooseMainFolder", path: f.old }));
  } finally { Module._load = original; }
  const preload = await fs.readFile("apps/desktop/preload/src/preload.cjs", "utf8");
  assert.match(preload, /storageChange:/);
  assert.match(preload, /docnest:storage-change:perform/);
});
test("blocked rollback never overwrites unrelated content and leaves all writers gated", async (t) => {
  const f = await fixture(t);
  const runtime = { beginStorageChange: () => ({ wait: async () => {}, release() {} }), getCommittedState: async () => ({}), runProject: async () => ({ outcome: "success" }) };
  const coordinator = createDesktopSyncCoordinator({ stateDirectory: path.join(f.root, "state"), repository: f.repository, runtime });
  let moves = 0;
  const service = createStorageChangeService({ repository: f.repository, syncCoordinator: coordinator, pickFolder: async () => f.destination,
    createFilesystem: async (rootPath) => {
      const helper = path.join(f.root, "helper");
      const native = new MacOSSafeFilesystem({ rootPath, helperExecutable: helper, executor: createSafeFilesystemCommandExecutor(helper) });
      return { async moveExclusive(from, to) {
        if (++moves === 2) {
          await fs.writeFile(path.join(f.old, "one_notion-mirror"), "unrelated new content");
          throw new Error("Move failed");
        }
        return native.moveExclusive(from, to);
      } };
    },
  });
  await service.perform({ type: "selectCandidate" });
  const state = await service.perform({ type: "moveExistingMirrors" });
  assert.equal(state.recoveryRequired, true);
  assert.equal((await f.repository.load()).mainFolder, f.old);
  assert.equal(await fs.readFile(path.join(f.old, "one_notion-mirror"), "utf8"), "unrelated new content");
  assert.equal(await fs.readFile(path.join(f.destination, "one_notion-mirror/modified.md"), "utf8"), "user edits");
  await assert.rejects(coordinator.runProject({ projectKey: "one", mode: "full" }), { code: "STORAGE_BUSY" });
  assert.equal((await service.perform({ type: "cancel" })).recoveryRequired, true);
});
