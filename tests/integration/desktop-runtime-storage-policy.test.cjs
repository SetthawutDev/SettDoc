/*
 * Purpose: Checks desktop runtime storage policy behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { createSyncRuntime } = require("../../apps/desktop/main/src/sync-runtime.cjs");
const { createDesktopSyncCoordinator } = require("../../apps/desktop/main/src/sync-coordinator.cjs");
const { LatestRunRepository } = require("../../packages/storage/src/latest-run-repository.cjs");
const { nativeFilesystem, createCommitter } = require("../helpers/native-storage.cjs");

async function fixture(t) {
  const mainFolder = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "docnest-b2-desktop-")));
  t.after(() => fs.rm(mainFolder, { recursive: true, force: true }));
  const stateDirectory = path.join(mainFolder, "state");
  const storageRoot = path.join(mainFolder, "mirror");
  await fs.mkdir(storageRoot);
  const project = { rootPageId: "root", displayTitle: "Synthetic", relativeMirrorFolder: "mirror", paused: false };
  const settings = { mainFolder, connection: { status: "connected" }, projects: [project], globallyPaused: false };
  const repository = { getProject: async (key) => key === "root" ? project : null, load: async () => settings,
    setProjectPause: async (_key, paused) => { project.paused = paused; } };
  const controls = { includeChild: true, childId: "child", childText: "Authoritative Notion",
    failArchive: false, blockFailureId: null, network: [], onBlocks: null,
    revision: "2026-10-26T00:00:00.000Z" };
  const factory = (root) => {
    const native = nativeFilesystem(root);
    return { inspectEntry: native.inspectEntry.bind(native), publishExclusive: native.publishExclusive.bind(native),
      exchangeEntries: native.exchangeEntries.bind(native), moveExclusive: async (...args) => {
        if (controls.failArchive && args[1].startsWith(".docnest/archive/")) throw Object.assign(new Error("synthetic archive failure"), {
          mutationState: "not_applied", durability: "not_attempted" });
        return native.moveExclusive(...args);
      }, removeEmptyDirectory: native.removeEmptyDirectory.bind(native) };
  };
  const createRuntime = () => createSyncRuntime({ stateDirectory, repository, safeFilesystemFactory: factory,
    credentialStore: { readToken: async () => "synthetic-token" }, fetchImpl: async (url, options) => {
      assert.equal(options.method, "GET");
      controls.network.push(url);
      const parsed = new URL(url);
      const parts = parsed.pathname.split("/");
      const id = parts.at(-1) === "children" ? parts.at(-2) : parts.at(-1);
      if (url.includes("/blocks/")) {
        await controls.onBlocks?.(id);
        if (id === controls.blockFailureId) throw Object.assign(new Error("Synthetic retrieval failed."), { code: "retrieval_failed" });
        const results = id === "root" && controls.includeChild
          ? [{ id: controls.childId, type: "child_page", child_page: { title: "Child" }, has_children: false }]
          : id === controls.childId ? [{ id: `block-${id}`, type: "paragraph", paragraph: { rich_text: [{ type: "text", text: { content: controls.childText } }] }, has_children: false }] : [];
        return { ok: true, json: async () => ({ object: "list", results, has_more: false, next_cursor: null }) };
      }
      return { ok: true, json: async () => ({ object: "page", id, last_edited_time: controls.revision,
        archived: false, in_trash: false,
        properties: { title: { type: "title", title: [{ type: "text", text: { content: id === "root" ? "Root" : "Child" } }] } } }) };
    } });
  const createCoordinator = (runtime = createRuntime(), latestRunRepository) => createDesktopSyncCoordinator({
    stateDirectory, repository, runtime, latestRunRepository,
  });
  return { mainFolder, stateDirectory, storageRoot, controls, repository, createRuntime, createCoordinator };
}

test("desktop runtime Incremental imports a newly created child through native storage", async (t) => {
  const f = await fixture(t);
  f.controls.includeChild = false;
  const coordinator = f.createCoordinator();
  assert.equal((await coordinator.runProject({ projectKey: "root", mode: "full" })).outcome, "success");
  f.controls.includeChild = true;
  f.controls.revision = "2026-10-26T00:01:00.000Z";
  const result = await coordinator.runProject({ projectKey: "root", mode: "incremental" });
  assert.equal(result.outcome, "success", JSON.stringify(result));
  assert.equal(result.mode, "incremental");
  const state = await f.createRuntime().getCommittedState("root");
  assert.ok(state.authoritativeHierarchy.some((page) => page.pageId === "child" && page.parentPageId === "root"));
  const manifest = JSON.parse(await fs.readFile(path.join(f.storageRoot, ".docnest/manifest.json"), "utf8"));
  const child = manifest.pages.find((page) => page.pageId === "child");
  const parent = manifest.pages.find((page) => page.pageId === "root");
  assert.equal(child.targetRelativePath, "Child/index.md");
  assert.match(await fs.readFile(path.join(f.storageRoot, child.targetRelativePath), "utf8"), /Authoritative Notion/);
  assert.match(await fs.readFile(path.join(f.storageRoot, parent.targetRelativePath), "utf8"), /\[Child\]\(Child\/index.md\)/);
});

test("Full Sync archives an old Page ID before publishing a new Page ID at the same path", async (t) => {
  const f = await fixture(t);
  const coordinator = f.createCoordinator();
  const first = await coordinator.runProject({ projectKey: "root", mode: "full" });
  assert.equal(first.outcome, "success", JSON.stringify(first));
  const before = JSON.parse(await fs.readFile(path.join(f.storageRoot, ".docnest/manifest.json"), "utf8"));
  const oldPage = before.pages.find((p) => p.pageId === "child");
  assert.ok(oldPage);
  const oldBytes = await fs.readFile(path.join(f.storageRoot, oldPage.targetRelativePath));

  f.controls.childId = "replacement-child";
  f.controls.childText = "New Notion page";
  const second = await coordinator.runProject({ projectKey: "root", mode: "full" });
  assert.equal(second.outcome, "success", JSON.stringify(second));
  const after = JSON.parse(await fs.readFile(path.join(f.storageRoot, ".docnest/manifest.json"), "utf8"));
  assert.equal(after.pages.some((p) => p.pageId === "child"), false);
  const replacement = after.pages.find((p) => p.pageId === "replacement-child");
  assert.ok(replacement);
  assert.equal(replacement.targetRelativePath, oldPage.targetRelativePath);
  assert.match(await fs.readFile(path.join(f.storageRoot, replacement.targetRelativePath), "utf8"), /New Notion page/);
  const archived = await fs.readdir(path.join(f.storageRoot, ".docnest/archive"));
  assert.equal(archived.length, 1);
  assert.ok((await fs.readFile(path.join(f.storageRoot, ".docnest/archive", archived[0]))).equals(oldBytes));
  assert.equal((await coordinator.runProject({ projectKey: "root", mode: "incremental" })).outcome, "success");
});

test("Full Sync does not archive the old Page ID when the replacement cannot be retrieved", async (t) => {
  const f = await fixture(t);
  const coordinator = f.createCoordinator();
  assert.equal((await coordinator.runProject({ projectKey: "root", mode: "full" })).outcome, "success");
  const before = JSON.parse(await fs.readFile(path.join(f.storageRoot, ".docnest/manifest.json"), "utf8"));
  const oldPage = before.pages.find((p) => p.pageId === "child");
  const oldBytes = await fs.readFile(path.join(f.storageRoot, oldPage.targetRelativePath));
  f.controls.childId = "replacement-child";
  f.controls.blockFailureId = "replacement-child";
  const attempt = await coordinator.runProject({ projectKey: "root", mode: "full" });
  assert.notEqual(attempt.outcome, "success");
  const after = JSON.parse(await fs.readFile(path.join(f.storageRoot, ".docnest/manifest.json"), "utf8"));
  assert.ok(after.pages.some((p) => p.pageId === "child"));
  assert.equal(after.pages.some((p) => p.pageId === "replacement-child"), false);
  assert.ok((await fs.readFile(path.join(f.storageRoot, oldPage.targetRelativePath))).equals(oldBytes));
  await assert.rejects(fs.readdir(path.join(f.storageRoot, ".docnest/archive")), { code: "ENOENT" });
});

test("restart between old-page archive and new-page publication shows Attention until resumed", async (t) => {
  const f = await fixture(t);
  const initial = f.createCoordinator();
  assert.equal((await initial.runProject({ projectKey: "root", mode: "full" })).outcome, "success");
  f.controls.childId = "replacement-child";
  f.controls.childText = "Recovered replacement";

  // Emulate a crash after Full wrote its durable cleanup intent, then after
  // the archive completed but before the second page-download pass.
  const runtime = f.createRuntime();
  const staged = await runtime.runProject({ projectKey: "root", mode: "full" });
  assert.equal(staged.outcome, "success");
  assert.deepEqual(staged.deferredPageIds, ["replacement-child"]);
  assert.equal((await runtime.finishCleanup("root")).pendingCount, 0);
  assert.equal((await runtime.getCleanupStatus("root")).missingPageCount, 1);

  const restarted = f.createCoordinator();
  await restarted.initialize();
  assert.equal(restarted.getProjectState("root").latestResult.outcome, "success");
  assert.equal(restarted.getProjectState("root").maintenance.status, "pending");
  assert.equal((await restarted.runProject({ projectKey: "root", mode: "incremental" })).outcome, "success");
  assert.equal((await f.createRuntime().getCleanupStatus("root")).missingPageCount, 0);
});

test("real runtime/coordinator retains pending Attention across failed archive, restart and Incremental", async (t) => {
  const f = await fixture(t);
  const first = f.createCoordinator();
  assert.equal((await first.runProject({ projectKey: "root", mode: "full" })).outcome, "success");
  f.controls.includeChild = false; f.controls.failArchive = true;
  const failed = await first.runProject({ projectKey: "root", mode: "full" });
  assert.equal(failed.outcome, "partial_success", JSON.stringify(failed));
  assert.equal(failed.summary.failed, 0);
  assert.equal(failed.issues[0].kind, "cleanup");
  const restartedRuntime = f.createRuntime();
  const restarted = f.createCoordinator(restartedRuntime);
  await restarted.initialize();
  assert.equal(restarted.getProjectState("root").latestResult.outcome, "partial_success");
  assert.equal(restarted.getProjectState("root").latestResult.issues[0].kind, "cleanup");
  const incremental = await restarted.runProject({ projectKey: "root", mode: "incremental" });
  assert.equal(incremental.mode, "incremental");
  assert.equal(incremental.outcome, "partial_success");
  assert.equal((await restartedRuntime.getCleanupStatus("root")).pendingCount, 1);
  f.controls.failArchive = false;
  const completed = await restarted.runProject({ projectKey: "root", mode: "incremental" });
  assert.equal(completed.outcome, "success", JSON.stringify(completed));
  assert.equal((await restartedRuntime.getCleanupStatus("root")).pendingCount, 0);
  const archive = await fs.readdir(path.join(f.storageRoot, ".docnest/archive"));
  assert.equal(archive.length, 1);
  assert.match(await fs.readFile(path.join(f.storageRoot, ".docnest/archive", archive[0]), "utf8"), /Authoritative Notion/);
  const third = f.createCoordinator();
  await third.initialize();
  assert.equal(third.getProjectState("root").latestResult.outcome, "success");
  assert.deepEqual(await fs.readdir(path.join(f.storageRoot, ".docnest/archive")), archive);
});

test("crash after Full persistence before cleanup/latest-result is Attention on reconstruction", async (t) => {
  const f = await fixture(t);
  const initial = f.createCoordinator();
  assert.equal((await initial.runProject({ projectKey: "root", mode: "full" })).outcome, "success");
  f.controls.includeChild = false;
  // Engine/runtime completed but coordinator never got to cleanup/latest-result.
  assert.equal((await f.createRuntime().runProject({ projectKey: "root", mode: "full" })).outcome, "success");
  const restarted = f.createCoordinator();
  await restarted.initialize();
  assert.equal(restarted.getProjectState("root").latestResult.outcome, "success");
  assert.equal(restarted.getProjectState("root").maintenance.status, "pending");
  assert.equal((await fs.readdir(path.join(f.storageRoot, ".docnest"))).includes("archive"), false);
  assert.equal((await restarted.runProject({ projectKey: "root", mode: "incremental" })).outcome, "success");
});

test("latest-result persistence failure cannot erase durable unfinished cleanup", async (t) => {
  const f = await fixture(t);
  const initial = f.createCoordinator();
  assert.equal((await initial.runProject({ projectKey: "root", mode: "full" })).outcome, "success");
  f.controls.includeChild = false; f.controls.failArchive = true;
  const persisted = new LatestRunRepository({ stateDirectory: f.stateDirectory });
  const brokenLatest = { load: persisted.load.bind(persisted), retain: persisted.retain.bind(persisted),
    set: async () => { throw new Error("latest-result disk failure"); } };
  await assert.rejects(f.createCoordinator(f.createRuntime(), brokenLatest).runProject({ projectKey: "root", mode: "full" }));
  const restarted = f.createCoordinator();
  await restarted.initialize();
  assert.equal(restarted.getProjectState("root").latestResult.outcome, "success");
  assert.equal(restarted.getProjectState("root").maintenance.status, "pending");
});

test("new runtime repairs managed bytes; legacy IPC cannot preserve edits or start migration", async (t) => {
  const f = await fixture(t);
  const runtime = f.createRuntime();
  assert.equal((await runtime.runProject({ projectKey: "root", mode: "full" })).outcome, "success");
  const manifestPath = path.join(f.storageRoot, ".docnest/manifest.json");
  const value = JSON.parse(await fs.readFile(manifestPath));
  const child = value.pages.find((p) => p.pageId === "child");
  await fs.writeFile(path.join(f.storageRoot, child.targetRelativePath), "local drift");
  assert.equal((await runtime.runProject({ projectKey: "root", mode: "incremental" })).outcome, "success");
  assert.match(await fs.readFile(path.join(f.storageRoot, child.targetRelativePath), "utf8"), /Authoritative Notion/);
  await fs.writeFile(path.join(f.storageRoot, child.targetRelativePath), "legacy local drift");
  await createCommitter().recordConflict({ storageRoot: f.storageRoot, projectId: "root", pageId: "child" });
  const before = await fs.readFile(manifestPath);
  await runtime.recoverStartup();
  assert.deepEqual(await fs.readFile(manifestPath), before);
  const fresh = f.createRuntime();
  assert.equal(await fresh.getConflictSnapshot("root"), null);
  assert.deepEqual(await fresh.resolveConflict({ projectKey: "root", descriptor: randomUUID(), action: "keep_local" }), { status: "unavailable" });
  await assert.rejects(runtime.runProject({ projectKey: "root", mode: "incremental" }), { code: "STORAGE_UNAVAILABLE" });
  assert.deepEqual(await fs.readFile(manifestPath), before);
});

test("storage relocation carries pending native evidence to the new registered root", async (t) => {
  const f = await fixture(t);
  const runtime = f.createRuntime();
  const coordinator = f.createCoordinator(runtime);
  assert.equal((await coordinator.runProject({ projectKey: "root", mode: "full" })).outcome, "success");
  f.controls.includeChild = false; f.controls.failArchive = true;
  assert.equal((await coordinator.runProject({ projectKey: "root", mode: "full" })).outcome, "partial_success");
  await coordinator.withStorageChange(async () => {
    await nativeFilesystem(f.mainFolder).moveExclusive("mirror", "moved-mirror");
    (await f.repository.getProject("root")).relativeMirrorFolder = "moved-mirror";
  });
  assert.equal((await runtime.getCleanupStatus("root")).pendingCount, 1);
  f.controls.failArchive = false;
  assert.equal((await coordinator.runProject({ projectKey: "root", mode: "incremental" })).outcome, "success");
  assert.equal((await runtime.getCleanupStatus("root")).pendingCount, 0);
  assert.equal((await fs.readdir(path.join(f.mainFolder, "moved-mirror/.docnest/archive"))).length, 1);
  await assert.rejects(fs.stat(f.storageRoot), { code: "ENOENT" });
});

test("project-removal barrier preserves pending records and cannot falsely acknowledge them", async (t) => {
  const f = await fixture(t);
  const runtime = f.createRuntime();
  const coordinator = f.createCoordinator(runtime);
  assert.equal((await coordinator.runProject({ projectKey: "root", mode: "full" })).outcome, "success");
  f.controls.includeChild = false; f.controls.failArchive = true;
  assert.equal((await coordinator.runProject({ projectKey: "root", mode: "full" })).outcome, "partial_success");
  const before = await fs.readdir(path.join(f.storageRoot, ".docnest/pending-cleanup"));
  const barrier = runtime.beginProjectRemoval("root");
  await barrier.wait();
  await assert.rejects(runtime.finishCleanup("root"), { code: "PROJECT_REMOVING" });
  f.controls.failArchive = false;
  await runtime.cleanupProject("root");
  barrier.release();
  assert.deepEqual(await fs.readdir(path.join(f.storageRoot, ".docnest/pending-cleanup")), before);
  // Explicit project cleanup is distinct from authoritative archive retirement.
  assert.equal((await runtime.getCleanupStatus("root")).pendingCount, 1);
});

test("cleanup status and startup do not recreate a missing registered mirror", async (t) => {
  const f = await fixture(t);
  await fs.rmdir(f.storageRoot);
  const runtime = f.createRuntime();
  await assert.rejects(runtime.getCleanupStatus("root"), { code: "STORAGE_UNAVAILABLE" });
  const coordinator = f.createCoordinator(runtime);
  await coordinator.initialize();
  await assert.rejects(fs.stat(f.storageRoot), { code: "ENOENT" });
  assert.equal(coordinator.getProjectState("root").latestResult, null);
  assert.equal(coordinator.getProjectState("root").maintenance.status, "unavailable");
});


test("R05 ownership uncertainty exposes the expected managed path, preserves bytes and survives restart", async (t) => {
  const f = await fixture(t);
  const coordinator = f.createCoordinator();
  await coordinator.runProject({ projectKey: "root", mode: "full" });
  const manifest = JSON.parse(await fs.readFile(path.join(f.storageRoot, ".docnest/manifest.json"), "utf8"));
  const entry = manifest.pages.find((page) => page.pageId === "child");
  const file = path.join(f.storageRoot, entry.targetRelativePath);
  // Rename keeps the original inode alive; replacing the path creates uncertainty.
  await fs.rename(file, file + ".original");
  await fs.writeFile(file, "synthetic unmanaged replacement");
  const result = await coordinator.runProject({ projectKey: "root", mode: "incremental" });
  assert.notEqual(result.outcome, "success");
  assert.ok(result.issues.some((issue) => issue.kind === "ownership" && issue.relativePath === entry.targetRelativePath));
  assert.equal(await fs.readFile(file, "utf8"), "synthetic unmanaged replacement");
  const restarted = f.createCoordinator(); await restarted.initialize();
  assert.ok(restarted.getProjectState("root").latestResult.issues.some((issue) => issue.kind === "ownership" && issue.relativePath === entry.targetRelativePath));
});

for (const failure of ["credentials", "storage"]) test(`REL-02 real runtime ${failure} preflight preserves its cause without a failed page or Notion request`, async (t) => {
  const f = await fixture(t);
  const code = failure === "credentials" ? "CREDENTIAL_NOT_FOUND" : "STORAGE_UNAVAILABLE";
  const repository = failure === "storage" ? { ...f.repository,
    load: async () => ({ ...await f.repository.load(), mainFolder: path.join(f.mainFolder, "missing-volume") }) } : f.repository;
  const runtime = createSyncRuntime({ stateDirectory: f.stateDirectory, repository,
    safeFilesystemFactory: (root) => nativeFilesystem(root),
    credentialStore: { readToken: async () => { throw Object.assign(new Error("PRIVATE"), { code: "CREDENTIAL_NOT_FOUND" }); } },
    fetchImpl: async () => assert.fail("No Notion request may occur during failed preflight") });
  const c = createDesktopSyncCoordinator({ stateDirectory: f.stateDirectory, repository, runtime });
  await assert.rejects(c.runProject({ projectKey: "root", mode: "full" }), { code });
  const result = c.getProjectState("root").latestResult;
  assert.equal(result.summary.failed, 0);
  assert.deepEqual(result.issues, [{ kind: "unknown", scope: "run", code }]);
  const stored = (await new LatestRunRepository({ stateDirectory: f.stateDirectory }).load()).runs[0];
  assert.equal(stored.summary.failed, 0);
  assert.deepEqual(stored.issues, result.issues);
  assert.doesNotMatch(JSON.stringify(stored), /PRIVATE|stack|message/);
});

test("shared queue preserves automatic Incremental due during Manual Full using real engine and committed native storage", async (t) => {
  const f = await fixture(t);
  const runtime = f.createRuntime();
  let now = Date.now();
  const calls = [];
  let release, entered;
  const gate = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  let hold = false, executing = 0;
  const coordinatedRuntime = { ...runtime, async runProject(input) {
    executing++;
    assert.equal(executing, 1);
    calls.push(input);
    try {
      if (hold) { hold = false; entered(); await gate; }
      return await runtime.runProject(input);
    } finally { executing--; }
  } };
  const makeCoordinator = () => createDesktopSyncCoordinator({ stateDirectory: f.stateDirectory,
    repository: f.repository, runtime: coordinatedRuntime, schedulerOptions: { clock: () => now } });
  const coordinator = makeCoordinator();
  await coordinator.initialize();
  assert.equal((await coordinator.runProject({ projectKey: "root", mode: "full" })).outcome, "success");
  const before = await runtime.getSchedulingState("root");
  hold = true;
  const manual = coordinator.runProject({ projectKey: "root", mode: "full" });
  await started;
  now = Date.parse(before.lastSuccessfulSyncAt) + 300001;
  await coordinator.evaluate(); await coordinator.evaluate();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].signal.aborted, false);
  const running = (await coordinator.getScheduleSnapshot()).projects[0];
  assert.equal(running.status, "running"); assert.equal(running.activeSource, "manual");
  // Restore wall time before execution: the real engine stamps commits with its system clock.
  now = Date.now();
  release();
  assert.equal((await manual).mode, "full");
  await coordinator.whenIdle();
  assert.deepEqual(calls.map(call => call.mode), ["full", "full", "incremental"]);
  const after = await runtime.getSchedulingState("root");
  assert.ok(Date.parse(after.lastSuccessfulSyncAt) >= Date.parse(before.lastSuccessfulSyncAt));
  assert.ok(Date.parse(after.lastFullReconciliationAt) >= Date.parse(before.lastFullReconciliationAt));
  now = Date.parse(after.lastSuccessfulSyncAt);
  const schedule = (await coordinator.getScheduleSnapshot()).projects[0];
  assert.equal(schedule.nextMode, "incremental");
  assert.equal(schedule.eligibleAt, now + 300000);
  const restarted = createDesktopSyncCoordinator({ stateDirectory: f.stateDirectory, repository: f.repository,
    runtime: f.createRuntime(), schedulerOptions: { clock: () => now } });
  await restarted.initialize();
  assert.deepEqual((await restarted.getScheduleSnapshot()).projects[0], schedule);
  assert.equal(restarted.getProjectState("root").latestResult.mode, "incremental");
  await coordinator.shutdown(); await restarted.shutdown();
});
