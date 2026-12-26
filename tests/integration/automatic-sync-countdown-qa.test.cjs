/*
 * Purpose: Checks automatic sync countdown qa behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { performance } = require("node:perf_hooks");
const fs = require("node:fs/promises");
const path = require("node:path");
const { fixture, T, I, iso, observations } = require("../helpers/automatic-sync-qa.cjs");
const interval = { incremental: I.incrementalMs, refresh_hierarchy: I.hierarchyMs, full: I.fullMs };

for (const mode of Object.keys(interval)) test(`automatic ${mode}: native committed metadata -> countdown -> timer evaluation -> queue -> real runtime -> next coverage`, async t => {
  const h = await fixture(t, mode), deadline = T + 90000;
  assert.deepEqual([I.incrementalMs, I.hierarchyMs, I.fullMs, I.evaluationMs], [300000, 900000, 86400000, 60000]);
  const key = { incremental: "incremental", refresh_hierarchy: "hierarchy", full: "full" }[mode];
  await h.coverage(0, { [key]: deadline - interval[mode] });
  const scheduled = await h.sample("scheduled");
  assert.equal(scheduled.projects[0].nextMode, mode); assert.equal(scheduled.projects[0].eligibleAt, deadline);
  await h.c.start(); assert.equal(h.calls.length, 0);
  h.setTime(T + 60000); await h.tick(); assert.equal(h.calls.length, 0);
  h.setTime(deadline - 1000); await h.sample("oneSecond");
  h.setTime(deadline); const due = await h.sample("due");
  h.events.push({ event: "countdown_zero", mode, at: h.now });
  assert.equal(due.projects[0].status, "due"); assert.equal(h.calls.length, 0);
  h.setTime(T + 120000); await h.tick(); await h.sample("running"); await h.c.whenIdle();
  assert.deepEqual(h.calls.map(c => c.mode), [mode]);
  const queue = h.events.find(e => e.event === "queue"), start = h.events.find(e => e.event === "start"), completion = h.events.find(e => e.event === "complete");
  assert.equal(queue.at, T + 120000); assert.equal(start.at, queue.at); assert.equal(completion.at, T + 122000);
  assert.equal(completion.outcome, "success"); assert.equal(h.c.getProjectState("p0").latestResult.outcome, "success");
  const after = await h.sample("completed"), coverage = await h.read();
  assert.equal(after.schedules.find(row => row.mode === mode).eligibleAt, completion.at + interval[mode]);
  assert.equal(coverage.lastSuccessfulSyncAt, mode === "refresh_hierarchy" ? iso(T) : iso(completion.at));
  assert.equal(coverage.lastHierarchyDiscovery.completedAt, mode === "incremental" ? iso(T) : iso(completion.at));
  assert.equal(coverage.lastFullReconciliationAt, mode === "full" ? iso(completion.at) : iso(T));
  observations[mode].coverage = coverage;
  const restarted = await h.restart();
  assert.deepEqual((await restarted.getScheduleSnapshot()).projects, after.projects);
  t.diagnostic(JSON.stringify({ mode, deadline: iso(deadline), evaluation: iso(queue.at), queued: iso(queue.at), start: iso(start.at), complete: iso(completion.at), schedulerDelayMs: queue.at - deadline, queueDelayMs: start.at - queue.at, next: after.projects[0] }));
});

for (const [label, expected] of [["incremental_and_hierarchy", ["incremental", "refresh_hierarchy"]], ["all_modes", ["full"]]]) test(`automatic selection policy: ${label}`, async t => {
  const h = await fixture(t, label);
  await h.coverage(0, { incremental: T - I.incrementalMs, hierarchy: T - I.hierarchyMs, full: label === "all_modes" ? T - I.fullMs : T });
  await h.sample("due"); await h.c.evaluate(); await h.c.whenIdle();
  assert.deepEqual(h.calls.map(c => c.mode), expected); assert.equal(h.maxActive, 1);
  await h.sample("completed");
  await h.c.evaluate(); await h.c.whenIdle(); assert.equal(h.calls.length, expected.length, "successful coverage must prevent repeat automatic jobs");
});

for (const mode of Object.keys(interval)) test(`manual ${mode}: actual mode-specific coverage restarts only the selected project`, async t => {
  const h = await fixture(t, `manual_${mode}`, 3), hold = h.hold("p0");
  const before = await h.sample("before"), original = await h.read();
  const run = h.c.runProject({ projectKey: "p0", mode }); await hold.entered.promise;
  const running = await h.sample("running");
  assert.equal(running.projects[0].status, "running"); assert.equal(running.projects[0].activeSource, "manual"); assert.equal(running.projects[0].activeMode, mode);
  assert.deepEqual(running.projects.slice(1), before.projects.slice(1));
  h.setTime(T + 60000); h.holds.delete("p0"); hold.release.resolve(); assert.equal((await run).outcome, "success"); await h.c.whenIdle();
  const after = await h.sample("completed"), coverage = await h.read();
  assert.deepEqual(after.projects.slice(1), before.projects.slice(1));
  const completion = T + 62000;
  assert.equal(coverage.lastSuccessfulSyncAt, mode === "refresh_hierarchy" ? original.lastSuccessfulSyncAt : iso(completion));
  assert.equal(coverage.lastHierarchyDiscovery.completedAt, mode === "incremental" ? original.lastHierarchyDiscovery.completedAt : iso(completion));
  assert.equal(coverage.lastFullReconciliationAt, mode === "full" ? iso(completion) : original.lastFullReconciliationAt);
  assert.equal(after.projects[0].eligibleAt, mode === "refresh_hierarchy" ? T + I.incrementalMs : completion + I.incrementalMs);
});

test("Automatic Incremental queues once during Manual Full, survives successful Full and waits without preemption", async t => {
  const h = await fixture(t, "overlap", 3), hold = h.hold("p0");
  await h.coverage(0, { incremental: T - I.incrementalMs + 90000 });
  for (const index of [1, 2]) await h.c.setProjectAutomaticPaused(`p${index}`, true);
  await h.sample("before"); await h.c.start();
  const manual = h.c.runProject({ projectKey: "p0", mode: "full" }); await hold.entered.promise;
  await h.sample("manualRunning");
  h.setTime(T + 90000); h.events.push({ event: "countdown_zero", mode: "incremental", at: h.now });
  h.setTime(T + 120000); await h.tick(); await h.c.evaluate(); await h.c.evaluate();
  const queued = h.scheduler.pending.filter(job => job.projectId === "p0");
  assert.equal(queued.length, 1); assert.equal(queued[0].mode, "incremental");
  assert.equal(h.scheduler.active.get("p0").controller.signal.aborted, false);
  await h.sample("queuedDuringManual");
  h.setTime(T + 180000); h.holds.delete("p0"); hold.release.resolve();
  assert.equal((await manual).outcome, "success"); await h.c.whenIdle();
  assert.deepEqual(h.calls.map(c => c.mode), ["full", "incremental"]); assert.equal(h.maxActive, 1);
  const starts = h.events.filter(e => e.event === "start"), complete = h.events.filter(e => e.event === "complete");
  assert.equal(starts[1].at, complete[0].at); assert.equal(starts[1].at, T + 182000);
  assert.equal(complete[1].at, T + 184000); assert.equal((await h.sample("completed")).projects[0].eligibleAt, T + 184000 + I.incrementalMs);
});

test("three independent deadlines, per-project cards, queue waiting, and eventual sequential execution", async t => {
  const h = await fixture(t, "three_projects", 3);
  await h.coverage(0, { incremental: T - I.incrementalMs + 120000 });
  // Project B has a real recent Incremental; advance it again before 5m so
  // hierarchy at 7m is the next eligible operation at the time it becomes due.
  await h.coverage(1, { hierarchy: T - I.hierarchyMs + 240000 });
  await h.coverage(2, { full: T - I.fullMs + 60000 });
  const initial = await h.sample("scheduled");
  assert.deepEqual(initial.projects.map(row => [row.nextMode, row.eligibleAt]), [["incremental", T + 120000], ["refresh_hierarchy", T + 240000], ["full", T + 60000]]);
  await h.c.start();
  const hold = h.hold("p2"); h.setTime(T + 60000); await h.tick(); await hold.entered.promise;
  h.setTime(T + 120000); await h.tick(); const waiting = await h.sample("waiting");
  assert.equal(waiting.projects[0].status, "waiting"); assert.equal(waiting.projects[2].status, "running");
  h.holds.delete("p2"); hold.release.resolve(); await h.c.whenIdle();
  h.setTime(T + 240000); await h.tick(); await h.c.whenIdle();
  assert.deepEqual(h.calls.map(c => [c.project, c.mode]), [["p2", "full"], ["p0", "incremental"], ["p1", "refresh_hierarchy"]]);
  assert.equal(h.maxActive, 1); await h.sample("completed");
});

test("failed/canceled manual Incremental invents no coverage; one failed automatic project does not block another", async t => {
  const h = await fixture(t, "failure_isolation", 3), before = await h.read();
  h.fail.add("p0"); h.setTime(T + 1000);
  const failed = await h.c.runProject({ projectKey: "p0", mode: "incremental" });
  assert.notEqual(failed.outcome, "success"); assert.deepEqual(await h.read(), before);
  h.fail.delete("p0"); const hold = h.hold("p0");
  const manual = h.c.runProject({ projectKey: "p0", mode: "incremental" }); await hold.entered.promise;
  h.c.cancelProject("p0"); h.holds.delete("p0"); hold.release.resolve();
  assert.equal((await manual).outcome, "canceled"); assert.deepEqual(await h.read(), before);
  h.fail.add("p0"); h.setTime(T + I.incrementalMs); await h.c.evaluate(); await h.c.whenIdle();
  assert.notEqual(h.c.getProjectState("p0").latestResult.outcome, "success");
  for (const id of ["p1", "p2"]) assert.equal(h.c.getProjectState(id).latestResult.outcome, "success");
  await h.sample("completed");
});

test("pause/resume, lightweight reads, invalid manifest safety and no repeated duplicate dispatch", async t => {
  const h = await fixture(t, "performance_safety", 3);
  h.resetMetrics(); const cpu = process.cpuUsage(), start = performance.now();
  for (let i = 0; i < 12; i++) await h.c.getScheduleSnapshot();
  const metrics = h.metrics(); assert.equal(metrics.pageInspections, 0); assert.equal(metrics.helperCalls, 72);
  observations.performance_safety.metrics = { ...metrics, snapshotReads: 12, projects: 3, elapsedMs: performance.now() - start, nodeCpuMicros: process.cpuUsage(cpu) };
  await h.c.setGlobalAutomaticPaused(true); h.resetMetrics();
  h.setTime(T + I.incrementalMs); await h.c.evaluate(); await h.sample("paused");
  assert.equal(h.calls.length, 0); assert.equal(h.metrics().helperCalls, 0);
  await h.c.setGlobalAutomaticPaused(false); await h.c.setProjectAutomaticPaused("p1", true);
  const manifestPath = path.join(h.settings.mainFolder, "p2", ".docnest/manifest.json"), bytes = await fs.readFile(manifestPath);
  await fs.writeFile(manifestPath, "invalid synthetic metadata");
  assert.equal((await h.sample("invalid")).projects[2].status, "unavailable");
  await h.c.evaluate(); await h.c.whenIdle(); assert.deepEqual(h.calls.map(c => c.project), ["p0"]);
  await fs.writeFile(manifestPath, bytes); await h.c.setProjectAutomaticPaused("p1", false);
  await h.c.evaluate(); await h.c.whenIdle(); assert.deepEqual(h.calls.map(c => c.project), ["p0", "p1", "p2"]);
  for (let i = 0; i < 10; i++) await h.c.evaluate(); await h.c.whenIdle(); assert.equal(h.calls.length, 3);
});

for (const mode of ["refresh_hierarchy", "full"]) test(`manual ${mode} failure and in-flight cancellation retain successful content/full coverage`, async t => {
  const h = await fixture(t, `manual_failure_${mode}`), before = await h.read();
  h.setTime(T + 1000); h.fail.add("p0");
  const failed = await h.c.runProject({ projectKey: "p0", mode });
  assert.notEqual(failed.outcome, "success");
  const afterFailure = await h.read();
  assert.equal(afterFailure.lastSuccessfulSyncAt, before.lastSuccessfulSyncAt);
  assert.equal(afterFailure.lastFullReconciliationAt, before.lastFullReconciliationAt);
  assert.equal(afterFailure.lastHierarchyDiscovery.complete, false);
  assert.equal(afterFailure.lastHierarchyDiscovery.successfulCompletedAt, before.lastHierarchyDiscovery.completedAt);
  assert.equal((await h.c.getScheduleSnapshot()).schedules[1].eligibleAt, T + I.hierarchyMs);
  await h.sample("failed");
  h.fail.clear(); let entered, release;
  const started = new Promise(resolve => { entered = resolve; }), gate = new Promise(resolve => { release = resolve; });
  h.setOnFetch(async () => { entered(); await gate; });
  const run = h.c.runProject({ projectKey: "p0", mode }); await started;
  h.c.cancelProject("p0"); release();
  assert.equal((await run).outcome, "canceled");
  const afterCancel = await h.read();
  assert.equal(afterCancel.lastSuccessfulSyncAt, before.lastSuccessfulSyncAt);
  assert.equal(afterCancel.lastFullReconciliationAt, before.lastFullReconciliationAt);
  assert.equal(afterCancel.lastHierarchyDiscovery.complete, false);
  assert.equal(afterCancel.lastHierarchyDiscovery.successfulCompletedAt, before.lastHierarchyDiscovery.completedAt);
  assert.equal((await h.c.getScheduleSnapshot()).schedules[1].eligibleAt, T + I.hierarchyMs);
  const restarted = await h.restart();
  assert.equal((await restarted.getScheduleSnapshot()).schedules[1].eligibleAt, T + I.hierarchyMs);
  observations[`manual_failure_${mode}`].coverage = { before, afterFailure, afterCancel };
  await h.sample("canceled");
});

test("manual priority through the real runtime preserves all waiting automatic work across three projects", async t => {
  const h = await fixture(t, "manual_priority", 3), hold = h.hold("p2");
  await h.coverage(0, { incremental: T - I.incrementalMs + 60000 });
  await h.coverage(1, { hierarchy: T - I.hierarchyMs + 60000 });
  await h.coverage(2, { full: T - I.fullMs });
  await h.c.evaluate(); await hold.entered.promise;
  h.setTime(T + 60000); await h.c.evaluate();
  const manual = h.c.runProject({ projectKey: "p1", mode: "full" });
  await new Promise(setImmediate);
  assert.equal(h.scheduler.pending.filter(job => job.source === "manual").length, 1);
  await h.sample("waiting");
  h.setTime(T + 120000); h.holds.delete("p2"); hold.release.resolve();
  await manual; await h.c.whenIdle();
  assert.deepEqual(h.calls.map(call => [call.project, call.mode]), [["p2", "full"], ["p1", "full"], ["p0", "incremental"], ["p1", "refresh_hierarchy"]]);
  assert.equal(h.maxActive, 1); await h.sample("completed");
});
