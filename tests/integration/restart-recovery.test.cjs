/*
 * Purpose: Checks restart recovery behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const { nativeHelperSources } = require("../../packages/platform-macos/src/native-helper-sources.cjs");

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { SettingsRepository } = require("../../packages/storage/src/settings-repository.cjs");
const { LatestRunRepository, validateLatestRuns } = require("../../packages/storage/src/latest-run-repository.cjs");
const { StorageMigrationRepository } = require("../../packages/storage/src/storage-migration-repository.cjs");
const { createDesktopSyncCoordinator } = require("../../apps/desktop/main/src/sync-coordinator.cjs");
const { createStorageChangeService } = require("../../apps/desktop/main/src/storage-change.cjs");
const { createSyncRuntime } = require("../../apps/desktop/main/src/sync-runtime.cjs");
const { MacOSSafeFilesystem } = require("../../packages/platform-macos/src/safe-filesystem.cjs");
const { createSafeFilesystemCommandExecutor } = require("../../packages/platform-macos/src/safe-filesystem-command-executor.cjs");
const { SafePageCommitter } = require("../../packages/storage/src/safe-page-commit.cjs");
const { createNormalizedPage } = require("../../packages/sync-core/src/normalized-page.cjs");
const { convertPageToCandidate } = require("../../packages/sync-core/src/markdown-converter.cjs");
let build, helper;
before(async () => {
  build = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-restart-native-"));
  helper = path.join(build, "safe-filesystem");
  await promisify(execFile)("/usr/bin/xcrun", ["clang", "-std=c11", "-Wall", "-Wextra", "-Werror", "-Wpedantic", "-Wconversion", "-Wshadow", "-Wformat=2", "-Wstrict-prototypes", "-Wmissing-prototypes", ...nativeHelperSources("packages/platform-macos/native/docnest-safe-filesystem.c"), "-o", helper]);
});
after(() => fs.rm(build, { recursive: true, force: true }));
const native = (rootPath) => new MacOSSafeFilesystem({ rootPath, helperExecutable: helper, executor: createSafeFilesystemCommandExecutor(helper) });
const summary = { committed: 3, relocated: 2, unchanged: 5, failed: 1, inaccessible: 2, conflicted: 1 };
const terminal = (mode = "full", outcome = "success") => ({ mode, outcome, summary,
  startedAt: "2026-10-01T00:00:00.000Z", completedAt: "2026-10-01T00:01:00.000Z" });
function deferred() { let resolve; const promise = new Promise((done) => { resolve = done; }); return { resolve, promise }; }
async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "docnest-restart-")));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const stateDirectory = path.join(root, "state"), old = path.join(root, "old"), destination = path.join(root, "new");
  await fs.mkdir(old); await fs.mkdir(destination);
  const repository = new SettingsRepository({ stateDirectory });
  await repository.setMainFolder(old);
  await repository.setConnectionMetadata({ status: "connected", workspaceId: "synthetic" });
  for (const key of ["a", "b", "c"]) {
    await repository.addProject({ rootPageId: key, rootPageUrl: `https://notion.so/${key}`, displayTitle: key, relativeMirrorFolder: key, paused: true });
    await fs.mkdir(path.join(old, key)); await fs.writeFile(path.join(old, key, "local.txt"), `protected-${key}`);
  }
  const latest = new LatestRunRepository({ stateDirectory });
  const journal = new StorageMigrationRepository({ stateDirectory });
  const runs = [];
  const runtime = { runProject: async (input) => { runs.push(input); return { mode: input.mode, outcome: "success", summary }; },
    getCommittedState: async () => ({}), applyRemovalCandidate: async () => ({ status: "removed" }),
    beginStorageChange: () => ({ wait: async () => {}, release() {} }),
    beginProjectRemoval: () => ({ wait: async () => {}, release() {} }) };
  const coordinator = (overrides = {}) => createDesktopSyncCoordinator({ stateDirectory, repository, runtime, ...overrides });
  const service = (syncCoordinator, overrides = {}) => createStorageChangeService({ repository, syncCoordinator,
    pickFolder: async () => destination, createFilesystem: async (rootPath) => native(rootPath), ...overrides });
  return { root, stateDirectory, old, destination, repository, latest, journal, runtime, runs, coordinator, service };
}
for (const outcome of ["success", "partial_success", "failed", "canceled"]) test(`${outcome} terminal result and counts survive restart with no active progress`, async (t) => {
  const f = await fixture(t);
  f.runtime.runProject = async () => ({ mode: "full", outcome, summary, errors: [new Error("PRIVATE ERROR")], content: "PRIVATE CONTENT", removalCandidates: [] });
  const first = f.coordinator(); await first.initialize();
  await first.runProject({ projectKey: "a", mode: "full" });
  const reconstructed = f.coordinator(); await reconstructed.initialize();
  const state = reconstructed.getProjectState("a");
  assert.equal(state.activity, "idle"); assert.equal(state.progress, null); assert.equal(state.activeMode, null);
  assert.equal(state.latestResult.outcome, outcome); assert.deepEqual(state.latestResult.summary, summary);
  assert.equal(state.latestResult.startedAt, first.getProjectState("a").latestResult.startedAt);
  assert.equal(state.latestResult.completedAt, first.getProjectState("a").latestResult.completedAt);
  const bytes = await fs.readFile(f.latest.filePath, "utf8");
  assert.doesNotMatch(bytes, /PRIVATE|Error|stack|content|removalCandidates/);
  assert.equal((await fs.stat(f.latest.filePath)).mode & 0o777, 0o600);
});
for (const mode of ["incremental", "refresh_hierarchy", "full"]) test(`${mode} Retry uses persisted failed and canceled modes`, async (t) => {
  const f = await fixture(t);
  for (const outcome of ["failed", "canceled"]) {
    await f.latest.set("a", terminal(mode, outcome));
    const restarted = f.coordinator(); await restarted.initialize();
    await restarted.retryProject("a"); assert.equal(f.runs.at(-1).mode, mode);
  }
});
test("missing or malformed history fabricates nothing and does not permit Retry", async (t) => {
  const f = await fixture(t);
  const corruptions = [null, "{", JSON.stringify({ schemaVersion: 999, runs: [] }),
    JSON.stringify({ schemaVersion: 1, runs: [{ projectKey: "a", ...terminal(), rawError: "PRIVATE" }] })];
  for (const corruption of corruptions) {
    if (corruption !== null) await fs.writeFile(f.latest.filePath, corruption);
    const restarted = f.coordinator(); await restarted.initialize();
    assert.equal(restarted.getProjectState("a").latestResult, null);
    await assert.rejects(restarted.retryProject("a"), { code: "NO_RETRY_AVAILABLE" });
    assert.equal(await fs.readFile(path.join(f.old, "a/local.txt"), "utf8"), "protected-a");
  }
  // Corrupt non-safety history can be replaced by a genuinely reached terminal run.
  await f.coordinator().runProject({ projectKey: "a", mode: "full" });
  assert.equal((await f.latest.load()).runs.length, 1);
});
test("strict history schema rejects unknown fields, negative/noninteger counts and invalid times/modes", () => {
  const valid = { projectKey: "a", ...terminal() };
  for (const run of [{ ...valid, mode: "automatic" }, { ...valid, outcome: "syncing" }, { ...valid, startedAt: "yesterday" },
    { ...valid, summary: { ...summary, failed: -1 } }, { ...valid, summary: { ...summary, failed: .5 } },
    { ...valid, summary: { ...summary, raw: "secret" } }, { ...valid, completedAt: "2025-01-01T00:00:00.000Z" }]) {
    assert.throws(() => validateLatestRuns({ schemaVersion: 1, runs: [run] }));
  }
});
test("previous durable latest survives a new active run and hard interruption", async (t) => {
  const f = await fixture(t); await f.latest.set("a", terminal("incremental", "partial_success"));
  const gate = deferred(); f.runtime.runProject = () => gate.promise;
  const first = f.coordinator(); await first.initialize();
  const pending = first.runProject({ projectKey: "a", mode: "full" });
  assert.equal(first.getProjectState("a").latestResult.mode, "incremental");
  const restarted = f.coordinator(); await restarted.initialize();
  assert.equal(restarted.getProjectState("a").activity, "idle");
  assert.equal(restarted.getProjectState("a").latestResult.mode, "incremental");
  first.cancelProject("a"); gate.resolve({ outcome: "canceled" }); await pending;
});
test("atomic replacement failure preserves old durable history without rewriting actual terminal outcome", async (t) => {
  const f = await fixture(t); await f.latest.set("a", terminal("incremental", "failed"));
  const previous = await fs.readFile(f.latest.filePath);
  const failing = new LatestRunRepository({ stateDirectory: f.stateDirectory, fileSystem: { ...fs, rename: async () => { throw new Error("Injected replacement failure"); } } });
  const coordinator = f.coordinator({ latestRunRepository: failing });
  await assert.rejects(coordinator.runProject({ projectKey: "a", mode: "full" }));
  assert.equal(coordinator.getProjectState("a").latestResult.outcome, "success");
  assert.deepEqual(await fs.readFile(f.latest.filePath), previous);
  assert.equal((await fs.readdir(f.stateDirectory)).some((name) => name.startsWith(".app-state-")), false);
});
test("concurrent completions and repository instances retain every project's latest result", async (t) => {
  const f = await fixture(t); const coordinator = f.coordinator();
  await Promise.all(["a", "b", "c"].map((projectKey) => coordinator.runProject({ projectKey, mode: "full" })));
  assert.deepEqual((await f.latest.load()).runs.map((run) => run.projectKey).sort(), ["a", "b", "c"]);
  await Promise.all(["a", "b", "c"].map((key) => new LatestRunRepository({ stateDirectory: f.stateDirectory }).set(key, terminal("incremental", "canceled"))));
  assert.equal((await f.latest.load()).runs.length, 3);
});
test("unregister failure retains latest; success cleans it; re-registration has no stale result", async (t) => {
  const f = await fixture(t); await f.latest.set("a", terminal());
  const coordinator = f.coordinator(); await coordinator.initialize();
  await assert.rejects(coordinator.withProjectRemoval("a", async () => { throw new Error("Unregister failed"); }));
  assert.equal((await f.latest.load()).runs.length, 1);
  const project = await f.repository.getProject("a");
  await coordinator.withProjectRemoval("a", () => f.repository.removeProject("a"));
  assert.equal((await f.latest.load()).runs.length, 0); assert.equal(coordinator.getProjectState("a").latestResult, null);
  await f.latest.set("a", terminal()); // Also handles stale cleanup left by an interrupted unregister.
  await coordinator.withProjectRegistration(() => f.repository.addProject(project), "a");
  assert.equal((await f.latest.load()).runs.length, 0); assert.equal(coordinator.getProjectState("a").latestResult, null);
});
for (const action of ["moveExistingMirrors", "createFreshMirrors"]) test(`${action} retains latest metadata outside both mirror pools`, async (t) => {
  const f = await fixture(t); await f.latest.set("a", terminal("refresh_hierarchy", "partial_success"));
  const coordinator = f.coordinator(); await coordinator.initialize();
  if (action === "createFreshMirrors") f.runtime.runProject = async () => { throw new Error("Later full fails"); };
  const service = f.service(coordinator); await service.perform({ type: "selectCandidate" });
  await service.perform({ type: action });
  await coordinator.whenIdle();
  const restarted = f.coordinator(); await restarted.initialize();
  assert.equal((await f.repository.load()).mainFolder, f.destination);
  if (action === "moveExistingMirrors") assert.equal(restarted.getProjectState("a").latestResult.mode, "refresh_hierarchy");
  for (const root of [f.old, f.destination]) await assert.rejects(fs.stat(path.join(root, "latest-runs.json")), { code: "ENOENT" });
});
async function crashMigration(f, window) {
  await assert.rejects(promisify(execFile)(process.execPath, ["tests/helpers/migration-crash.cjs", f.root, helper, window]), (error) => error.code === 77);
  assert.notEqual((await f.journal.load()).migration, null);
}
for (const window of ["before-first", "1", "2", "before-commit", "after-commit"]) test(`real process interruption at ${window} recovers one coherent pool`, async (t) => {
  const f = await fixture(t); await f.latest.set("a", terminal());
  await crashMigration(f, window);
  const coordinator = f.coordinator(), service = f.service(coordinator);
  await service.recoverStartup(); await coordinator.initialize();
  assert.equal(coordinator.isStorageChanging(), false); assert.equal(await service.getSnapshot(), null);
  assert.equal((await f.journal.load()).migration, null);
  const committedRoot = window === "after-commit" ? f.destination : f.old;
  const emptyRoot = window === "after-commit" ? f.old : f.destination;
  assert.equal((await f.repository.load()).mainFolder, committedRoot);
  for (const key of ["a", "b", "c"]) {
    assert.equal(await fs.readFile(path.join(committedRoot, key, "local.txt"), "utf8"), `protected-${key}`);
    await assert.rejects(fs.lstat(path.join(emptyRoot, key)), { code: "ENOENT" });
  }
  assert.equal(coordinator.getProjectState("a").latestResult.outcome, "success");
  await coordinator.runProject({ projectKey: "a", mode: "full" });
});
for (const sabotage of ["occupied-original", "identity-mismatch", "changed-root", "malformed-journal"]) test(`${sabotage} remains durably gated across restarts and protects unrelated content`, async (t) => {
  const f = await fixture(t); await crashMigration(f, "1");
  if (sabotage === "occupied-original") await fs.writeFile(path.join(f.old, "a"), "unrelated");
  if (sabotage === "identity-mismatch") {
    // Retain the original inode elsewhere so the replacement cannot reuse it.
    await fs.rename(path.join(f.destination, "a"), path.join(f.destination, "saved"));
    await fs.mkdir(path.join(f.destination, "a")); await fs.writeFile(path.join(f.destination, "a/local.txt"), "unrelated");
  }
  if (sabotage === "changed-root") {
    await fs.rename(f.old, `${f.old}-saved`); await fs.mkdir(f.old);
  }
  if (sabotage === "malformed-journal") await fs.writeFile(f.journal.filePath, '{"schemaVersion":1,"migration":{}}');
  const bytes = await fs.readFile(f.journal.filePath);
  for (let restart = 0; restart < 2; restart++) {
    const runtime = createSyncRuntime({ stateDirectory: f.stateDirectory, repository: f.repository, safeFilesystemFactory: async (root) => native(root),
      credentialStore: { readToken: async () => assert.fail("Gated writers cannot read credentials") },
      fetchImpl: async () => assert.fail("Gated writers cannot access network") });
    const coordinator = f.coordinator({ runtime });
    const service = f.service(coordinator);
    await service.recoverStartup(); await coordinator.initialize();
    assert.equal(coordinator.isStorageChanging(), true);
    assert.equal((await service.getSnapshot()).recoveryRequired, true);
    assert.equal((await service.perform({ type: "cancel" })).recoveryRequired, true);
    await assert.rejects(coordinator.runProject({ projectKey: "b", mode: "full" }), { code: "STORAGE_BUSY" });
    await assert.rejects(coordinator.retryProject("a"), { code: "STORAGE_BUSY" });
    await coordinator.evaluate(); await coordinator.whenIdle();
    await assert.rejects(runtime.resolveConflict({ projectKey: "b", descriptor: "12345678-1234-4123-8123-123456789abc", action: "keep_local" }), { code: "STORAGE_BUSY" });
    assert.deepEqual(await fs.readFile(f.journal.filePath), bytes);
  }
  if (sabotage === "occupied-original") assert.equal(await fs.readFile(path.join(f.old, "a"), "utf8"), "unrelated");
  if (sabotage === "identity-mismatch") assert.equal(await fs.readFile(path.join(f.destination, "a/local.txt"), "utf8"), "unrelated");
});
test("safe reconciliation alone clears a previously durable recovery gate", async (t) => {
  const f = await fixture(t); await crashMigration(f, "1");
  await fs.writeFile(path.join(f.old, "a"), "unrelated");
  const blocked = f.coordinator(); await f.service(blocked).recoverStartup();
  assert.equal(blocked.isStorageChanging(), true);
  // Owner resolves the occupied path; application recovery never removes it.
  await fs.rename(path.join(f.old, "a"), path.join(f.old, "owner-saved.txt"));
  const restarted = f.coordinator(); await f.service(restarted).recoverStartup();
  assert.equal(restarted.isStorageChanging(), false); assert.equal((await f.journal.load()).migration, null);
  assert.equal(await fs.readFile(path.join(f.old, "owner-saved.txt"), "utf8"), "unrelated");
});
test("intent cannot move directories when atomic intent publication fails", async (t) => {
  const f = await fixture(t);
  const journal = new StorageMigrationRepository({ stateDirectory: f.stateDirectory, fileSystem: { ...fs, rename: async () => { throw new Error("Intent failed"); } } });
  const service = f.service(f.coordinator(), { migrationRepository: journal });
  await service.perform({ type: "selectCandidate" });
  assert.equal((await service.perform({ type: "moveExistingMirrors" })).phase, "failure");
  for (const key of ["a", "b", "c"]) assert.equal(await fs.readFile(path.join(f.old, key, "local.txt"), "utf8"), `protected-${key}`);
  assert.deepEqual(await fs.readdir(f.destination), []);
});
for (const committed of [false, true]) test(`Fresh restart ${committed ? "after" : "before"} configuration commit honors configured root without a move journal`, async (t) => {
  const f = await fixture(t);
  const gate = deferred(); f.runtime.runProject = () => gate.promise;
  const originalCoordinator = f.coordinator();
  const service = f.service(originalCoordinator); await service.perform({ type: "selectCandidate" });
  if (committed) await service.perform({ type: "createFreshMirrors" });
  const restarted = f.coordinator(); await f.service(restarted).recoverStartup(); await restarted.initialize();
  assert.equal((await f.repository.load()).mainFolder, committed ? f.destination : f.old);
  assert.equal((await f.journal.load()).migration, null);
  assert.equal(await fs.readFile(path.join(f.old, "a/local.txt"), "utf8"), "protected-a");
  gate.resolve({ outcome: "failed", mode: "full" });
  await originalCoordinator.whenIdle();
});
async function interruptedPage(f) {
  const storageRoot = path.join(f.old, "a");
  const page = createNormalizedPage({ pageId: "a", title: "Synthetic", blocks: [] });
  const first = convertPageToCandidate({ projectId: "a", targetRelativePath: "index.md", page });
  const safeFilesystemFactory = async (root) => native(root);
  const committer = new SafePageCommitter({ safeFilesystemFactory });
  await committer.commit({ storageRoot, candidate: first });
  const secondPage = createNormalizedPage({ pageId: "a", title: "Updated synthetic", blocks: [] });
  const second = convertPageToCandidate({ projectId: "a", targetRelativePath: "index.md", page: secondPage });
  // Use the existing production checkpoint immediately after exclusive activation.
  let stopped = false;
  const interrupted = new SafePageCommitter({ safeFilesystemFactory, safeCommitCheckpoint: async (name) => {
    if (!stopped && name === "after_page_mutation") { stopped = true; throw new Error("Synthetic stop"); }
  } });
  await assert.rejects(interrupted.commit({ storageRoot, candidate: second }), /Synthetic stop/);
  const manifest = () => fs.readFile(path.join(storageRoot, ".docnest/manifest.json"), "utf8").then(JSON.parse);
  assert.equal((await manifest()).pages[0].generatedHash, first.generatedHash);
  return { storageRoot, first, second, manifest, safeFilesystemFactory };
}
test("paused startup recovers activated local transaction offline before allowing a new writer", async (t) => {
  const f = await fixture(t), page = await interruptedPage(f);
  await f.repository.setGlobalPause(true);
  let credentials = 0, network = 0;
  const runtime = createSyncRuntime({ stateDirectory: f.stateDirectory, repository: f.repository,
    safeFilesystemFactory: page.safeFilesystemFactory,
    credentialStore: { readToken: async () => {
      credentials++;
      assert.equal((await page.manifest()).pages[0].generatedHash, page.second.generatedHash);
      throw new Error("Offline fixture");
    } }, fetchImpl: async () => { network++; throw new Error("Offline"); } });
  const coordinator = f.coordinator({ runtime }); await coordinator.initialize();
  assert.equal((await page.manifest()).pages[0].generatedHash, page.second.generatedHash);
  assert.equal(credentials, 0); assert.equal(network, 0);
  assert.equal((await f.repository.load()).globallyPaused, true);
  assert.equal((await f.repository.getProject("a")).paused, true);
  await assert.rejects(coordinator.runProject({ projectKey: "a", mode: "full" }), /Offline fixture/);
  assert.equal(credentials, 1); assert.equal(network, 0);
});
test("unrecoverable local transaction blocks its project without erasing another project's latest result", async (t) => {
  const f = await fixture(t), page = await interruptedPage(f);
  await fs.writeFile(path.join(page.storageRoot, "index.md"), "protected local edit");
  await f.latest.set("b", terminal());
  const runtime = createSyncRuntime({ stateDirectory: f.stateDirectory, repository: f.repository, safeFilesystemFactory: page.safeFilesystemFactory,
    credentialStore: { readToken: async () => assert.fail("Blocked transaction must stay offline") },
    fetchImpl: async () => assert.fail("Blocked transaction must stay offline") });
  const coordinator = f.coordinator({ runtime }); await coordinator.initialize();
  await assert.rejects(coordinator.runProject({ projectKey: "a", mode: "full" }), { code: "STORAGE_UNAVAILABLE" });
  assert.equal(coordinator.getProjectState("b").latestResult.outcome, "success");
  assert.equal(await fs.readFile(path.join(page.storageRoot, "index.md"), "utf8"), "protected local edit");
  const healthy = await runtime.getCommittedState("b"); assert.equal(healthy.rootPageId, "b");
});
test("unavailable local project storage isolates recovery and retains healthy latest state", async (t) => {
  const f = await fixture(t); await f.latest.set("b", terminal());
  await fs.rename(path.join(f.old, "a"), path.join(f.old, "owner-saved"));
  await fs.symlink(path.join(f.old, "owner-saved"), path.join(f.old, "a"));
  const runtime = createSyncRuntime({ stateDirectory: f.stateDirectory, repository: f.repository, safeFilesystemFactory: async (root) => native(root),
    credentialStore: { readToken: async () => assert.fail("Recovery requires no credentials") }, fetchImpl: async () => assert.fail("Recovery requires no network") });
  const coordinator = f.coordinator({ runtime }); await coordinator.initialize();
  assert.equal(coordinator.getProjectState("b").latestResult.outcome, "success");
  await assert.rejects(runtime.runProject({ projectKey: "a", mode: "full" }), { code: "STORAGE_UNAVAILABLE" });
  assert.equal((await runtime.getCommittedState("b")).rootPageId, "b");
});
test("concurrent registration leaves another project's new completed latest result intact", async (t) => {
  const f = await fixture(t); const coordinator = f.coordinator();
  const registrationGate = deferred();
  const pending = coordinator.withProjectRegistration(async () => {
    await registrationGate.promise;
    return f.repository.addProject({ rootPageId: "new", rootPageUrl: "https://notion.so/new", displayTitle: "new", relativeMirrorFolder: "new", paused: false });
  }, "new");
  await coordinator.runProject({ projectKey: "b", mode: "full" });
  registrationGate.resolve(); await pending;
  assert.equal((await f.latest.load()).runs.find((run) => run.projectKey === "b").outcome, "success");
});
test("effective mode and a thrown failure survive restart without private error fields", async (t) => {
  const f = await fixture(t);
  f.runtime.runProject = async (input) => {
    input.onProgress({ stage: "Discovering pages…" }, "full");
    throw new Error("PRIVATE failure");
  };
  await assert.rejects(f.coordinator().runProject({ projectKey: "a", mode: "incremental" }), /PRIVATE/);
  const restarted = f.coordinator(); await restarted.initialize();
  assert.equal(restarted.getProjectState("a").latestResult.mode, "full");
  assert.equal(restarted.getProjectState("a").latestResult.outcome, "failed");
  assert.doesNotMatch(await fs.readFile(f.latest.filePath, "utf8"), /PRIVATE|stack/);
});
test("staged malformed write leaves previous valid durable latest untouched", async (t) => {
  const f = await fixture(t); await f.latest.set("a", terminal());
  const previous = await fs.readFile(f.latest.filePath);
  const repository = new LatestRunRepository({ stateDirectory: f.stateDirectory, fileSystem: {
    ...fs, readFile: async (entry, ...args) => path.basename(entry).startsWith(".app-state-") ? "{}" : fs.readFile(entry, ...args),
  } });
  await assert.rejects(repository.set("a", terminal("incremental", "failed")));
  assert.deepEqual(await fs.readFile(f.latest.filePath), previous);
});
test("restored latest uses safe renderer outcome/count mapping for every completed outcome", async (t) => {
  const f = await fixture(t);
  const syncFs = require("node:fs"), vm = require("node:vm"), { createRequire } = require("node:module");
  const source = path.resolve("apps/desktop/main/src/sync-ipc.cjs"), localRequire = createRequire(source);
  for (const outcome of ["success", "partial_success", "failed", "canceled"]) {
    await f.latest.set("a", terminal("refresh_hierarchy", outcome));
    const restarted = f.coordinator(); await restarted.initialize();
    const handlers = new Map(), module = { exports: {} };
    vm.runInNewContext(syncFs.readFileSync(source, "utf8"), { module,
      require: (name) => name === "electron" ? { ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) } } : localRequire(name) });
    module.exports.registerSyncIpc({ syncCoordinator: restarted });
    const snapshot = handlers.get("docnest:sync:get")(null, "a");
    // This fixture always has four failed pages, including its stored success case.
    // All screens must show Attention and allow Retry for that inconsistent history.
    assert.equal(snapshot.latestRun.outcome, outcome === "partial_success" || outcome === "success" ? "partialSuccess" : outcome);
    assert.equal(snapshot.latestRun.mode, "refresh_hierarchy");
    assert.deepEqual(JSON.parse(JSON.stringify(snapshot.latestRun.counts)), { successful: 5, skipped: 5, failed: 4 });
    assert.equal(snapshot.progress, null);
    assert.equal(snapshot.latestRun.retryAvailable, true);
  }
});
test("returning available storage re-establishes safe state before lifting the per-project recovery block", async (t) => {
  const f = await fixture(t);
  await fs.rename(path.join(f.old, "a"), path.join(f.old, "saved"));
  await fs.symlink(path.join(f.old, "saved"), path.join(f.old, "a"));
  const runtime = createSyncRuntime({ stateDirectory: f.stateDirectory, repository: f.repository, safeFilesystemFactory: async (root) => native(root),
    credentialStore: { readToken: async () => { throw new Error("Offline"); } }, fetchImpl: async () => assert.fail("Recovery is local") });
  await runtime.recoverStartup();
  await assert.rejects(runtime.getCommittedState("a"), { code: "STORAGE_UNAVAILABLE" });
  await fs.unlink(path.join(f.old, "a")); await fs.rename(path.join(f.old, "saved"), path.join(f.old, "a"));
  assert.equal((await runtime.getCommittedState("a")).rootPageId, "a");
});
test("inconsistent committed destination stays authoritative and gated across restart", async (t) => {
  const f = await fixture(t); await crashMigration(f, "after-commit");
  await fs.rename(path.join(f.destination, "a"), path.join(f.destination, "owner-saved"));
  for (let restart = 0; restart < 2; restart++) {
    const coordinator = f.coordinator(), service = f.service(coordinator);
    await service.recoverStartup(); await coordinator.initialize();
    assert.equal((await f.repository.load()).mainFolder, f.destination);
    assert.equal((await service.getSnapshot()).phase, "failure");
    assert.equal((await service.getSnapshot()).recoveryRequired, true);
    assert.equal(coordinator.isStorageChanging(), true);
    assert.notEqual((await f.journal.load()).migration, null);
    await assert.rejects(coordinator.runProject({ projectKey: "b", mode: "full" }), { code: "STORAGE_BUSY" });
  }
  assert.equal(await fs.readFile(path.join(f.destination, "owner-saved/local.txt"), "utf8"), "protected-a");
  assert.deepEqual(await fs.readdir(f.old), []);
});
test("absent project mirrors remain absent through intent recovery and receive no fabricated latest", async (t) => {
  const f = await fixture(t); await fs.rm(path.join(f.old, "c"), { recursive: true });
  await crashMigration(f, "before-first");
  assert.equal((await fs.stat(f.journal.filePath)).mode & 0o777, 0o600);
  const coordinator = f.coordinator(); await f.service(coordinator).recoverStartup(); await coordinator.initialize();
  assert.equal(coordinator.getProjectState("c").latestResult, null);
  await assert.rejects(fs.lstat(path.join(f.old, "c")), { code: "ENOENT" });
  assert.equal(coordinator.isStorageChanging(), false);
});
test("unregistered project errors never become persisted latest runs", async (t) => {
  const f = await fixture(t);
  f.runtime.runProject = async () => { throw Object.assign(new Error("Not registered"), { code: "PROJECT_NOT_FOUND" }); };
  const coordinator = f.coordinator();
  await assert.rejects(coordinator.runProject({ projectKey: "unknown", mode: "full" }), { code: "PROJECT_NOT_FOUND" });
  assert.equal(coordinator.getProjectState("unknown").latestResult, null);
  assert.equal((await f.latest.load()).runs.length, 0);
});
test("a destination name beginning with dots still uses the narrow shared filesystem root", async (t) => {
  const f = await fixture(t);
  const destination = path.join(f.root, "..destination"); await fs.rename(f.destination, destination);
  const roots = [];
  const service = f.service(f.coordinator(), { pickFolder: async () => destination,
    createFilesystem: async (root) => { roots.push(root); return native(root); } });
  await service.perform({ type: "selectCandidate" });
  assert.equal((await service.perform({ type: "moveExistingMirrors" })).phase, "moved");
  assert.ok(roots.length > 0); assert.ok(roots.every((root) => root === f.root));
});
