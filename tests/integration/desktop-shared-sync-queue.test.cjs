/*
 * Purpose: Checks desktop shared sync queue behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { SyncProjectStorage } = require("../../packages/storage/src/sync-project-storage.cjs");
const { nativeFilesystem } = require("../helpers/native-storage.cjs");
const { createDesktopSyncCoordinator } = require("../../apps/desktop/main/src/sync-coordinator.cjs");
const { memoryLatestRuns } = require("../helpers/memory-latest-runs.cjs");
const { createPageCandidate } = require("../../packages/sync-core/src/page-candidate.cjs");
const { createSourceMap } = require("../../packages/sync-core/src/source-map.cjs");
const { SCHEDULER_INTERVALS: I } = require("../../packages/sync-core/src/sync-scheduler.cjs");
const NOW = Date.parse("2026-11-01T00:00:00Z");
const iso = value => new Date(value).toISOString();
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }

async function fixture(t) {
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "docnest-shared-queue-")));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const storage = new SyncProjectStorage({ safeFilesystemFactory: nativeFilesystem, notionAuthoritative: true });
  const inputs = [0, 1, 2].map(i => ({ projectId: `p${i}`, rootPageId: `p${i}`, storageRoot: path.join(directory, `p${i}`) }));
  const content = input => [{ pageId: input.projectId, revision: null, pageReferenceIds: [] }];
  for (const input of inputs) {
    await fs.mkdir(input.storageRoot);
    const markdown = "# Synthetic\n";
    const candidate = createPageCandidate({ projectId: input.projectId, pageId: input.projectId, targetRelativePath: "index.md", markdown,
      sourceMap: createSourceMap({ notionPageId: input.projectId, markdown, blocks: [] }) });
    assert.equal((await storage.committer.commit({ storageRoot: input.storageRoot, candidate })).status, "committed");
    await storage.saveProjectState({ storageRoot: input.storageRoot, project: { ...input, content: content(input),
      lastSuccessfulSyncAt: iso(NOW), lastHierarchyDiscovery: { complete: true, completedAt: iso(NOW) }, lastFullReconciliationAt: iso(NOW) } });
  }
  const settings = { connection: { status: "connected" }, mainFolder: directory, globallyPaused: false,
    projects: inputs.map(input => ({ rootPageId: input.projectId, relativeMirrorFolder: input.projectId, paused: false })) };
  const repository = { async load() { return settings; }, async getProject(id) { return settings.projects.find(p => p.rootPageId === id); },
    async setGlobalPause(value) { settings.globallyPaused = value; }, async setProjectPause(id, value) { (await this.getProject(id)).paused = value; } };
  let now = NOW, executing = 0, beforeRun = async () => {}, outcome = "success";
  const calls = [];
  const read = id => storage.readSchedulingState(inputs.find(input => input.projectId === id));
  const runtime = {
    getSchedulingState: read,
    async getCommittedState() { throw Error("Expensive mirror validation is forbidden in schedule reads"); },
    beginStorageChange() { return { async wait() {}, release() {} }; },
    async runProject(input) {
      assert.equal(++executing, 1); calls.push(input);
      try {
        await beforeRun(input);
        const result = input.signal.aborted ? "canceled" : outcome;
        if (result === "success") {
          const project = inputs.find(p => p.projectId === input.projectKey), previous = await read(input.projectKey);
          await storage.saveProjectState({ storageRoot: project.storageRoot, project: { ...previous, ...project, content: content(project),
            lastSuccessfulSyncAt: iso(now),
            lastHierarchyDiscovery: input.mode === "incremental" ? previous.lastHierarchyDiscovery : { complete: true, completedAt: iso(now) },
            lastFullReconciliationAt: input.mode === "full" ? iso(now) : previous.lastFullReconciliationAt } });
        }
        return { mode: input.mode, outcome: result, removalCandidates: [] };
      } finally { executing--; }
    },
  };
  const make = () => createDesktopSyncCoordinator({ stateDirectory: path.join(directory, "state"), repository, runtime,
    latestRunRepository: memoryLatestRuns(), schedulerOptions: { clock: () => now, maxConcurrentProjects: 3 } });
  return { coordinator: make(), make, read, calls, settings, setTime(value) { now = value; },
    setBeforeRun(value) { beforeRun = value; }, setOutcome(value) { outcome = value; } };
}

test("manual priority, automatic deduplication, exact modes, per-project committed deadlines and sequential execution", async t => {
  const h = await fixture(t), gate = deferred(), entered = deferred();
  h.setBeforeRun(async input => { if (h.calls.length === 1) { entered.resolve(); await gate.promise; } });
  const manual = h.coordinator.runProject({ projectKey: "p0", mode: "full" }); await entered.promise;
  const before = await h.coordinator.getScheduleSnapshot();
  assert.equal(before.projects[0].activeSource, "manual");
  h.setTime(NOW + I.incrementalMs);
  await h.coordinator.evaluate(); await h.coordinator.evaluate();
  const waiting = await h.coordinator.getScheduleSnapshot();
  assert.equal(waiting.projects[1].status, "waiting");
  assert.equal(h.calls[0].signal.aborted, false);
  const otherManual = h.coordinator.runProject({ projectKey: "p1", mode: "refresh_hierarchy" });
  await new Promise(setImmediate);
  gate.resolve(); assert.equal((await manual).outcome, "success");
  await otherManual; await h.coordinator.whenIdle();
  assert.deepEqual(h.calls.map(input => [input.projectKey, input.mode]), [
    ["p0", "full"], ["p1", "refresh_hierarchy"], ["p0", "incremental"], ["p1", "incremental"], ["p2", "incremental"],
  ]);
  const final = await h.coordinator.getScheduleSnapshot();
  assert.equal(final.projects[0].eligibleAt, NOW + 2 * I.incrementalMs);
  assert.equal((await h.read("p0")).lastFullReconciliationAt, iso(NOW + I.incrementalMs));
  assert.equal((await h.read("p2")).lastFullReconciliationAt, iso(NOW));
  await h.coordinator.setGlobalAutomaticPaused(true);
  assert.ok((await h.coordinator.getScheduleSnapshot()).projects.every(row => row.status === "paused"));
  await h.coordinator.shutdown();
});

test("manual completion changes only its own committed countdown; failed and canceled runs invent no success; unrelated jobs continue", async t => {
  const h = await fixture(t);
  h.setTime(NOW + 1000);
  const before = (await h.coordinator.getScheduleSnapshot()).projects;
  await h.coordinator.runProject({ projectKey: "p0", mode: "full" });
  const after = (await h.coordinator.getScheduleSnapshot()).projects;
  assert.equal(after[0].eligibleAt, NOW + 1000 + I.incrementalMs);
  assert.deepEqual(after.slice(1), before.slice(1));
  const committed = await h.read("p1");
  for (const outcome of ["failed", "canceled"]) {
    h.setOutcome(outcome);
    assert.equal((await h.coordinator.runProject({ projectKey: "p1", mode: "full" })).outcome, outcome);
    assert.deepEqual(await h.read("p1"), committed);
  }
  h.setOutcome("success"); h.setTime(NOW + I.incrementalMs);
  h.setBeforeRun(async input => { if (input.projectKey === "p1") throw Error("Synthetic project failure"); });
  await h.coordinator.evaluate(); await h.coordinator.whenIdle();
  assert.deepEqual(await h.read("p1"), committed);
  assert.equal((await h.read("p2")).lastSuccessfulSyncAt, iso(NOW + I.incrementalMs));
  const restricted = (await h.coordinator.getScheduleSnapshot()).projects[1];
  assert.equal(restricted.eligibleAt, NOW + I.incrementalMs + I.failureRetryMs);
  const restarted = h.make();
  assert.equal((await restarted.getScheduleSnapshot()).projects[1].status, "due");
  await h.coordinator.shutdown(); await restarted.shutdown();
});

test("shutdown cancels the active writer and resolves waiting manual requests without running them", async t => {
  const h = await fixture(t), entered = deferred();
  h.setBeforeRun(input => new Promise(resolve => { entered.resolve(); input.signal.addEventListener("abort", resolve, { once: true }); }));
  const running = h.coordinator.runProject({ projectKey: "p0", mode: "full" }); await entered.promise;
  const waiting = h.coordinator.runProject({ projectKey: "p1", mode: "full" });
  await new Promise(setImmediate);
  const before = await h.read("p0");
  await h.coordinator.shutdown();
  assert.equal((await running).outcome, "canceled"); assert.equal((await waiting).outcome, "canceled");
  assert.equal(h.calls.length, 1); assert.deepEqual(await h.read("p0"), before);
  await assert.rejects(h.coordinator.runProject({ projectKey: "p2", mode: "full" }), { code: "APP_STOPPING" });
});

test("update checks and API failures leave an active synchronization and shared queue intact", async t => {
  const { createUpdateChecker } = require("../../apps/desktop/main/src/update-checker.cjs");
  const h = await fixture(t), gate = deferred(), entered = deferred();
  h.setBeforeRun(async () => { entered.resolve(); await gate.promise; });
  const running = h.coordinator.runProject({ projectKey: "p0", mode: "full" });
  await entered.promise;
  const before = await h.coordinator.getScheduleSnapshot();
  const signal = h.calls[0].signal;
  const checker = createUpdateChecker({ currentVersion: "1.0.1", fetch: async () => { throw new Error("offline"); } });
  assert.equal((await checker.check()).status, "failed");
  assert.equal(signal.aborted, false);
  assert.deepEqual(await h.coordinator.getScheduleSnapshot(), before);
  assert.equal(h.calls.length, 1);
  gate.resolve(); assert.equal((await running).outcome, "success");
  await h.coordinator.shutdown();
});
