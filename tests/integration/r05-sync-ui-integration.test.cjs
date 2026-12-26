/*
 * Purpose: Checks r05 sync ui integration behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createDesktopSyncCoordinator } = require("../../apps/desktop/main/src/sync-coordinator.cjs");
const { SCHEDULER_INTERVALS: I } = require("../../packages/sync-core/src/sync-scheduler.cjs");
const { memoryLatestRuns } = require("../helpers/memory-latest-runs.cjs");
const NOW = Date.parse("2026-10-01T12:00:00Z");
const iso = at => new Date(at).toISOString();
const committed = (at = NOW) => ({ lastSuccessfulSyncAt: iso(at), lastHierarchyDiscovery: { complete: true, completedAt: iso(at) }, lastFullReconciliationAt: iso(at) });
function gate() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
function harness(count = 1) {
  const settings = { connection: { status: "connected" }, mainFolder: "/synthetic/mirror", globallyPaused: false,
    projects: Array.from({ length: count }, (_, n) => ({ rootPageId: `p${n}`, relativeMirrorFolder: `p${n}`, paused: false })) };
  const states = new Map(settings.projects.map(p => [p.rootPageId, committed()]));
  const calls = [], gates = new Map(), outcomes = new Map();
  const running = new Set();
  let now = NOW, upgrade = false;
  const latest = memoryLatestRuns();
  const repository = { async load() { return settings; }, async getProject(id) { return settings.projects.find(p => p.rootPageId === id) ?? null; },
    async setGlobalPause(value) { settings.globallyPaused = value; }, async setProjectPause(id, value) { (await this.getProject(id)).paused = value; } };
  const runtime = { async getCommittedState(id) { return states.get(id); },
    async runProject(input) {
      assert.equal(running.has(input.projectKey), false, "one writer per project"); running.add(input.projectKey); calls.push(input);
      try {
        const mode = upgrade ? "full" : input.mode;
        input.onProgress({ stage: "Synthetic run" }, mode);
        await gates.get(input.projectKey)?.promise;
        const outcome = input.signal.aborted ? "canceled" : outcomes.get(input.projectKey) ?? "success";
        if (outcome === "success") {
          const prior = states.get(input.projectKey) ?? {};
          states.set(input.projectKey, { ...prior, lastSuccessfulSyncAt: iso(now),
            ...(mode !== "incremental" ? { lastHierarchyDiscovery: { complete: true, completedAt: iso(now) } } : {}),
            ...(mode === "full" ? { lastFullReconciliationAt: iso(now) } : {}) });
        }
        return { mode, outcome, removalCandidates: [] };
      } finally { running.delete(input.projectKey); }
    }, async applyRemovalCandidate() { return { status: "removed" }; },
    beginProjectRemoval() { return { async wait() {}, release() {} }; },
  };
  const create = () => createDesktopSyncCoordinator({ stateDirectory: "/synthetic/state", repository, runtime, latestRunRepository: latest,
    schedulerOptions: { clock: () => now, timer: { setInterval() { return 1; }, clearInterval() {} } } });
  const c = create();
  return { c, create, states, settings, calls, gates, outcomes, runtime, advance(ms) { now += ms; }, upgrade() { upgrade = true; } };
}
for (const mode of ["incremental", "refresh_hierarchy", "full"]) {
  test(`countdown -> manual ${mode} -> committed countdown`, async () => {
    const h = harness(); const hold = gate(); h.gates.set("p0", hold);
    assert.equal((await h.c.getScheduleSnapshot()).nextMode, "incremental");
    const run = h.c.runProject({ projectKey: "p0", mode });
    await new Promise(setImmediate);
    assert.equal((await h.c.getScheduleSnapshot()).activeMode, mode);
    assert.equal(h.c.getProjectState("p0").activeMode, mode);
    h.advance(60000); hold.resolve(); await run;
    const snapshot = await h.c.getScheduleSnapshot();
    assert.equal(snapshot.activeMode, null);
    assert.equal(snapshot.schedules[0].eligibleAt, NOW + 60000 + I.incrementalMs);
  });
}
for (const mode of ["incremental", "refresh_hierarchy"]) {
  test(`runtime ${mode} upgrade to Full agrees across active state, schedule and history`, async () => {
    const h = harness(), hold = gate(); h.gates.set("p0", hold); h.upgrade();
    const run = h.c.runProject({ projectKey: "p0", mode }); await new Promise(setImmediate);
    assert.equal(h.c.getProjectState("p0").activeMode, "full");
    assert.equal((await h.c.getScheduleSnapshot()).activeMode, "full");
    h.advance(60000); hold.resolve(); await run;
    assert.equal(h.c.getProjectState("p0").latestResult.mode, "full");
    assert.equal((await h.c.getScheduleSnapshot()).schedules[2].eligibleAt, NOW + 60000 + I.fullMs);
  });
}
test("Auto policy reservation never claims Incremental before mode selection completes", async () => {
  const h = harness(); const hold = gate(); let reads = 0;
  h.runtime.getCommittedState = async () => { if (++reads === 1) await hold.promise; return {}; };
  const run = h.c.requestSync("p0"); await new Promise(setImmediate);
  const state = h.c.getProjectState("p0");
  assert.equal(state.activity, "syncing");
  assert.equal(state.activeMode, null);
  await h.c.evaluate(); // An automatic Full waits behind the still-determining writer.
  const schedule = await h.c.getScheduleSnapshot();
  assert.equal(schedule.activeMode, null);
  assert.deepEqual(schedule.schedules.map(row => row.status), ["blocked", "blocked", "queued"]);
  assert.equal(h.calls.length, 0);
  hold.resolve(); assert.equal((await run).mode, "full"); await h.c.whenIdle();
});
test("Due automatic Full waits on a manual writer and reports actual executing mode", async () => {
  const h = harness(); const hold = gate(); h.gates.set("p0", hold);
  const run = h.c.runProject({ projectKey: "p0", mode: "incremental" });
  h.advance(I.fullMs); await h.c.evaluate(); await h.c.evaluate();
  const snapshot = await h.c.getScheduleSnapshot();
  assert.equal(snapshot.activeMode, "incremental");
  assert.equal(h.c.getProjectState("p0").activeMode, "incremental");
  assert.equal(h.calls.length, 1);
  hold.resolve(); await run; await h.c.whenIdle();
  assert.deepEqual(h.calls.map(x => x.mode), ["incremental", "full"]);
});
test("two simultaneous automatic deadlines leave queued work behind one scheduler writer", async () => {
  const h = harness(2); const hold = gate(); h.gates.set("p0", hold);
  h.states.set("p0", {}); h.states.set("p1", {});
  await h.c.evaluate();
  const snapshot = await h.c.getScheduleSnapshot();
  assert.equal(snapshot.activeMode, "full"); assert.equal(snapshot.schedules[2].status, "queued");
  assert.equal(h.c.getProjectState("p1").activity, "queued", "waiting work is distinct from a running operation");
  assert.equal(h.calls.length, 1);
  await h.c.getScheduleSnapshot(); assert.equal(h.calls.length, 1);
  hold.resolve(); await h.c.whenIdle(); assert.equal(h.calls.length, 2);
});
test("explicit Full on a queued project retains separate manual and automatic operations", async () => {
  const h = harness(2), a = gate(), b = gate(); h.gates.set("p0", a); h.gates.set("p1", b);
  h.states.set("p0", {}); h.states.set("p1", {});
  await h.c.evaluate();
  const run = h.c.runProject({ projectKey: "p1", mode: "full" }); await new Promise(setImmediate);
  a.resolve(); await new Promise(setImmediate); await new Promise(setImmediate);
  assert.equal((await h.c.getScheduleSnapshot()).activeMode, "full");
  b.resolve(); await run; await h.c.whenIdle();
  assert.equal(h.calls.filter(x => x.projectKey === "p1").length, 2);
});
for (const outcome of ["failed", "partial_success", "canceled"]) {
  test(`automatic ${outcome} keeps committed deadlines and applies retry restriction`, async () => {
    const h = harness(); h.advance(I.incrementalMs); h.outcomes.set("p0", outcome);
    await h.c.evaluate(); await h.c.whenIdle();
    const snapshot = await h.c.getScheduleSnapshot();
    assert.equal(snapshot.activeMode, null);
    assert.equal(snapshot.schedules[0].eligibleAt, NOW + I.incrementalMs + I.failureRetryMs);
    assert.equal(h.c.getProjectState("p0").latestResult.outcome, outcome);
  });
}
test("manual failure, Retry and Cancel preserve coordinator state without fabricated coverage", async () => {
  const h = harness(); h.advance(I.incrementalMs); h.outcomes.set("p0", "failed");
  await h.c.runProject({ projectKey: "p0", mode: "incremental" });
  assert.equal((await h.c.getScheduleSnapshot()).schedules[0].status, "due");
  h.outcomes.delete("p0"); const hold = gate(); h.gates.set("p0", hold);
  const retry = h.c.retryProject("p0"); await new Promise(setImmediate);
  h.c.cancelProject("p0");
  assert.equal(h.c.getProjectState("p0").activity, "canceling");
  hold.resolve(); await retry;
  assert.equal(h.c.getProjectState("p0").latestResult.outcome, "canceled");
  assert.equal((await h.c.getScheduleSnapshot()).schedules[0].status, "due");
});
test("pause, all paused and overdue resume recompute earliest eligible project", async () => {
  const h = harness(2); h.states.set("p1", committed(NOW - 60000));
  assert.equal((await h.c.getScheduleSnapshot()).schedules[0].eligibleAt, NOW + I.incrementalMs - 60000);
  await h.c.setProjectAutomaticPaused("p1", true);
  assert.equal((await h.c.getScheduleSnapshot()).schedules[0].eligibleAt, NOW + I.incrementalMs);
  await h.c.setProjectAutomaticPaused("p0", true);
  assert.equal((await h.c.getScheduleSnapshot()).status, "running");
  assert.ok((await h.c.getScheduleSnapshot()).schedules.every((row) => row.status === "paused" && row.eligibleAt === null));
  h.advance(I.incrementalMs); await h.c.setProjectAutomaticPaused("p1", false);
  assert.equal((await h.c.getScheduleSnapshot()).schedules[0].status, "due");
  await h.c.evaluate(); await h.c.whenIdle(); assert.deepEqual(h.calls.map(x => x.projectKey), ["p1"]);
});
test("deleting a queued project removes it from schedule and prevents execution", async () => {
  const h = harness(2), hold = gate(); h.gates.set("p0", hold);
  h.states.set("p0", {}); h.states.set("p1", {}); await h.c.evaluate();
  await h.c.withProjectRemoval("p1", async () => { h.settings.projects.splice(1); });
  assert.equal((await h.c.getScheduleSnapshot()).schedules[2].status, "syncing");
  hold.resolve(); await h.c.whenIdle(); assert.equal(h.calls.length, 1);
});
test("restart projects schedule from committed coverage, independently of latest-run history", async () => {
  const h = harness(); await h.c.runProject({ projectKey: "p0", mode: "full" });
  h.advance(60000); const restarted = h.create(); await restarted.initialize();
  assert.equal(restarted.getProjectState("p0").latestResult.mode, "full");
  assert.deepEqual(await restarted.getScheduleSnapshot(), await h.c.getScheduleSnapshot());
});
test("clock moves and sleep preserve absolute eligibility without dispatching extra work", async () => {
  const h = harness(); const deadline = (await h.c.getScheduleSnapshot()).schedules[0].eligibleAt;
  h.advance(-60000); assert.equal((await h.c.getScheduleSnapshot()).schedules[0].eligibleAt, deadline);
  h.advance(3600000); assert.equal((await h.c.getScheduleSnapshot()).schedules[0].status, "due");
  assert.equal(h.calls.length, 0);
});
test("shutdown and disconnected scheduler expose unavailable data", async () => {
  const h = harness(); h.settings.connection.status = "disconnected";
  assert.equal((await h.c.getScheduleSnapshot()).status, "unavailable");
  h.runtime.beginStorageChange = () => ({ async wait() {}, release() {} });
  await h.c.shutdown(); assert.equal(await h.c.getScheduleSnapshot(), null);
});

test("UI-RECOVERY-01 pause sequence preserves both flags and restores manual modes under global pause", async () => {
  const h = harness();
  h.states.set("p0", {}); // All automatic modes are due, so any dispatch is observable.
  await h.c.setProjectAutomaticPaused("p0", true);
  await h.c.setGlobalAutomaticPaused(true);
  assert.equal(h.settings.globallyPaused, true);
  assert.equal(h.settings.projects[0].paused, true);
  await h.c.setGlobalAutomaticPaused(false);
  assert.equal(h.settings.globallyPaused, false);
  assert.equal(h.settings.projects[0].paused, true);
  await h.c.evaluate(); await h.c.whenIdle();
  assert.equal(h.calls.length, 0, "global Resume must not resume the project");
  await h.c.setGlobalAutomaticPaused(true);
  await h.c.setProjectAutomaticPaused("p0", false);
  assert.equal(h.settings.globallyPaused, true);
  assert.equal(h.settings.projects[0].paused, false);
  await h.c.evaluate(); await h.c.whenIdle();
  assert.equal(h.calls.length, 0, "project Resume must not resume automatic dispatch globally");
  await h.c.requestSync("p0");
  for (const mode of ["incremental", "refresh_hierarchy", "full"]) {
    await h.c.runProject({ projectKey: "p0", mode });
    assert.equal(h.calls.at(-1).mode, mode);
  }
  assert.equal(h.calls.length, 4);
  await h.c.setGlobalAutomaticPaused(false);
  assert.equal(h.settings.globallyPaused, false);
  assert.equal(h.settings.projects[0].paused, false);
});
