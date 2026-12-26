/*
 * Purpose: Checks desktop sync schedule behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const { createRequire } = require("node:module");
const { SyncScheduler, SCHEDULER_INTERVALS: I } = require("../../packages/sync-core/src/sync-scheduler.cjs");
const { readSyncSchedule } = require("../../apps/desktop/main/src/sync-schedule.cjs");
const { createDesktopSyncCoordinator } = require("../../apps/desktop/main/src/sync-coordinator.cjs");
const { memoryLatestRuns } = require("../helpers/memory-latest-runs.cjs");
const NOW = Date.parse("2026-10-01T12:00:00Z");
const iso = (value) => new Date(value).toISOString();
const committed = (at = NOW) => ({ lastSuccessfulSyncAt: iso(at), lastHierarchyDiscovery: { complete: true, completedAt: iso(at) }, lastFullReconciliationAt: iso(at) });
function harness(count = 1) {
  const projects = Array.from({ length: count }, (_, index) => ({ projectId: `p${index}`, rootPageId: `p${index}`, storageRoot: `/mirror/p${index}` }));
  const states = new Map(projects.map((project) => [project.projectId, committed()]));
  const pause = new Set();
  let now = NOW, globallyPaused = false;
  const scheduler = new SyncScheduler({
    projectProvider: { async listProjects() { return projects; }, async getCommittedState(project) { const state = states.get(project.projectId); if (state instanceof Error) throw state; return state; } },
    pauseStateProvider: {
      async getGlobalAutomaticPaused() { return globallyPaused; }, async setGlobalAutomaticPaused(value) { globallyPaused = value; },
      async getProjectAutomaticPaused(id) { return pause.has(id); }, async setProjectAutomaticPaused(id, value) { value ? pause.add(id) : pause.delete(id); },
    },
    syncRunner: { async run({ mode }) { return { mode, outcome: "failed" }; } },
    removalExecutor: { async applyRemovalCandidate() {} }, clock: () => now,
  });
  return { scheduler, states, projects, pause, advance(ms) { now += ms; }, read: (active) => readSyncSchedule(scheduler, active) };
}

test("all modes use committed coverage and exact scheduler intervals; reading never schedules", async () => {
  const h = harness();
  h.scheduler.latestRuns.set("p0", { completedAt: iso(NOW + 100000) });
  const before = h.scheduler.getState();
  const result = await h.read();
  assert.equal(result.nextMode, "incremental");
  assert.deepEqual(result.schedules.map((row) => row.eligibleAt), [NOW + I.incrementalMs, NOW + I.hierarchyMs, NOW + I.fullMs]);
  assert.deepEqual(h.scheduler.getState(), before);
  h.advance(222000);
  assert.equal((await h.read()).schedules[0].eligibleAt - (NOW + 222000), 78000);
  h.advance(78000);
  assert.equal((await h.read()).schedules[0].status, "due");
  h.advance(60000);
  assert.equal((await h.read()).schedules[0].eligibleAt, NOW + I.incrementalMs);
});

test("earliest eligible time is chosen independently across multiple projects and pauses", async () => {
  const h = harness(3);
  h.states.set("p1", { ...committed(), lastSuccessfulSyncAt: iso(NOW - 120000) });
  h.states.set("p2", { ...committed(), lastHierarchyDiscovery: { complete: true, completedAt: iso(NOW - 600000) }, lastFullReconciliationAt: iso(NOW - 3600000) });
  let result = await h.read();
  assert.deepEqual(result.schedules.map((row) => row.eligibleAt), [NOW + 180000, NOW + 300000, NOW + I.fullMs - 3600000]);
  h.pause.add("p1");
  assert.equal((await h.read()).schedules[0].eligibleAt, NOW + I.incrementalMs);
  await h.scheduler.setGlobalAutomaticPaused(true);
  result = await h.read();
  assert.equal(result.status, "paused");
  assert.ok(result.schedules.every((row) => row.status === "paused" && row.eligibleAt === null));
});

test("Full due or retry-restricted Full blocks smaller automatic modes", async () => {
  const h = harness();
  h.states.set("p0", {});
  h.scheduler.automaticNotBefore.set("p0", { full: NOW + I.failureRetryMs });
  const result = await h.read();
  assert.equal(result.nextMode, "full");
  assert.deepEqual(result.schedules.map((row) => row.status), ["blocked", "blocked", "scheduled"]);
  assert.equal(result.schedules[2].eligibleAt, NOW + I.failureRetryMs);
});

test("smaller modes whose deadline follows Full coverage wait for the next committed state", async () => {
  const h = harness();
  h.states.set("p0", { ...committed(), lastFullReconciliationAt: iso(NOW - I.fullMs + 60000) });
  const result = await h.read();
  assert.equal(result.nextMode, "full");
  assert.deepEqual(result.schedules.map((row) => row.status), ["blocked", "blocked", "scheduled"]);
  assert.equal(result.schedules[2].eligibleAt, NOW + 60000);
});

test("all project pauses suppress deadlines, and a manual queue is still visible", async () => {
  const h = harness(2);
  h.pause.add("p0"); h.pause.add("p1");
  assert.equal((await h.read()).status, "running");
  assert.ok((await h.read()).schedules.every((row) => row.status === "paused" && row.eligibleAt === null));
  h.scheduler.pending.push({ projectId: "p0", mode: "full", source: "manual" });
  const result = await h.read();
  assert.equal(result.status, "running");
  assert.equal(result.schedules[2].status, "queued");
});

test("a run on one project does not hide an earlier deadline on another", async () => {
  const h = harness(2);
  const result = await h.read(new Map([["p0", { mode: "incremental" }]]));
  assert.equal(result.activeMode, "incremental");
  assert.equal(result.schedules[0].status, "scheduled");
  assert.equal(result.schedules[0].eligibleAt, NOW + I.incrementalMs);
});

for (const [mode, index] of [["incremental", 0], ["refresh_hierarchy", 1], ["full", 2]]) {
  test(`${mode} failure retry is read from the real scheduler`, async () => {
    const h = harness();
    const state = committed();
    if (mode === "incremental") state.lastSuccessfulSyncAt = iso(NOW - I.incrementalMs);
    if (mode === "refresh_hierarchy") state.lastHierarchyDiscovery.completedAt = iso(NOW - I.hierarchyMs);
    if (mode === "full") state.lastFullReconciliationAt = iso(NOW - I.fullMs);
    h.states.set("p0", state);
    await h.scheduler.evaluate();
    await h.scheduler.whenIdle();
    const row = (await h.read()).schedules[index];
    assert.equal(row.status, "scheduled");
    assert.equal(row.eligibleAt, NOW + I.failureRetryMs);
  });
}

test("active coordinator writers, queued jobs and covering Full are reflected without extra runs", async () => {
  const h = harness(2);
  await h.scheduler.setProjectAutomaticPaused("p0", true);
  const active = new Map([["p0", { mode: "full" }]]);
  h.scheduler.pending.push({ projectId: "p1", mode: "full", source: "automatic" });
  let result = await h.read(active);
  assert.equal(result.activeMode, "full");
  assert.equal(result.schedules[2].status, "queued");
  assert.equal(result.nextMode, "full");
  assert.equal(result.schedules[0].status, "blocked");
  h.projects.splice(1);
  result = await h.read(active);
  assert.equal(result.status, "running");
  assert.equal(result.activeMode, "full");
  assert.equal(result.schedules[2].status, "syncing");
});

test("real evaluation leaves a queued Full behind a single writer and snapshot reads cannot dispatch it", async () => {
  const h = harness(2);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let calls = 0;
  h.scheduler.syncRunner = { async run({ mode }) { calls++; await gate; return { mode, outcome: "success" }; } };
  h.states.set("p0", {}); h.states.set("p1", {});
  await h.scheduler.evaluate();
  const result = await h.read();
  assert.equal(calls, 1);
  assert.equal(result.activeMode, "full");
  assert.equal(result.schedules[2].status, "queued");
  assert.equal(h.scheduler.active.size, 1);
  assert.equal(h.scheduler.pending.length, 1);
  release(); await h.scheduler.whenIdle();
  assert.equal(calls, 2);
});

test("unknown committed state is immediately Full due; failed reads are unavailable and isolated", async () => {
  const h = harness(2);
  h.states.set("p0", new Error("unreadable"));
  assert.equal((await h.read()).schedules[0].eligibleAt, NOW + I.incrementalMs);
  h.states.set("p1", new Error("unreadable"));
  assert.equal((await h.read()).status, "unavailable");
  h.projects.length = 0;
  assert.equal((await h.read()).status, "unavailable");
});

test("coordinator exposes the schedule and reports a manual writer's effective mode", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const settings = { connection: { status: "connected" }, mainFolder: "/mirror", globallyPaused: false, projects: [{ rootPageId: "p0", relativeMirrorFolder: "p0", paused: false }] };
  const coordinator = createDesktopSyncCoordinator({
    stateDirectory: "/state", latestRunRepository: memoryLatestRuns(),
    repository: { async load() { return settings; }, async getProject() { return settings.projects[0]; } },
    runtime: { async getCommittedState() { return committed(); }, async runProject({ mode }) { await gate; return { mode, outcome: "success", removalCandidates: [] }; } },
    schedulerOptions: { clock: () => NOW },
  });
  assert.equal((await coordinator.getScheduleSnapshot()).schedules[0].eligibleAt, NOW + I.incrementalMs);
  const run = coordinator.runProject({ projectKey: "p0", mode: "full" });
  assert.equal((await coordinator.getScheduleSnapshot()).activeMode, "full");
  release(); await run;
  assert.equal((await coordinator.getScheduleSnapshot()).activeMode, null);
});

test("dashboard IPC and preload expose only the read-only schedule getter and gate unavailable storage", async () => {
  const source = path.resolve(__dirname, "../../apps/desktop/main/src/dashboard-ipc.cjs");
  const localRequire = createRequire(source), handlers = new Map(), module = { exports: {} };
  const settings = { connection: { status: "connected" }, mainFolder: "/mirror" };
  let writable = true, reads = 0;
  vm.runInNewContext(fs.readFileSync(source, "utf8"), { module, require: (name) => {
    if (name === "electron") return { app: { getPath: () => "/state" }, ipcMain: { handle: (key, handler) => handlers.set(key, handler) } };
    if (name === "node:fs/promises") return { async stat() { return { isDirectory: () => writable }; }, async access() {} };
    if (name.includes("settings-repository")) return { SettingsRepository: class { async load() { return settings; } } };
    return localRequire(name);
  } });
  const snapshot = { status: "paused", schedules: [] };
  module.exports.registerDashboardIpc({ syncCoordinator: { async getScheduleSnapshot() { reads++; return snapshot; } } });
  const get = handlers.get("docnest:sync-schedule:get");
  assert.equal(await get(), snapshot);
  writable = false; assert.equal(await get(), null);
  writable = true; settings.connection.status = "disconnected"; assert.equal(await get(), null);
  assert.equal(reads, 1);
  let api;
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, "../../apps/desktop/preload/src/preload.cjs"), "utf8"), {
    require: () => ({ contextBridge: { exposeInMainWorld: (_name, value) => { api = value; } }, ipcRenderer: { invoke: (channel) => channel } }),
  });
  assert.deepEqual(Object.keys(api.syncSchedule), ["getSnapshot"]);
  assert.equal(api.syncSchedule.getSnapshot(), "docnest:sync-schedule:get");
});


test("global pause/resume preserves project pauses, active writers, manual work and committed deadlines", async () => {
  const h = harness(2);
  await h.scheduler.setProjectAutomaticPaused("p0", true);
  const active = new Map([["p1", { mode: "incremental" }]]);
  h.scheduler.pending.push({ projectId: "p0", mode: "full", source: "manual" });
  await h.scheduler.setGlobalAutomaticPaused(true);
  assert.equal((await h.read(active)).status, "paused");
  assert.equal((await h.read(active)).activeMode, "incremental");
  assert.equal(active.size, 1);
  await h.scheduler.setGlobalAutomaticPaused(false);
  assert.equal(await h.scheduler.readProjectAutomaticPaused("p0"), true);
  assert.equal((await h.read()).status, "running");
  assert.equal((await h.read()).schedules[0].eligibleAt, NOW + I.incrementalMs);
  await h.scheduler.whenIdle();
  await h.scheduler.setProjectAutomaticPaused("p1", true);
  await h.scheduler.setGlobalAutomaticPaused(true);
  await h.scheduler.setGlobalAutomaticPaused(false);
  assert.equal((await h.read()).status, "running");
  assert.ok((await h.read()).schedules.every((row) => row.eligibleAt === null));
});

test("Settings validated IPC calls the existing coordinator global pause API and confirms persisted state", async () => {
  const source = path.resolve(__dirname, "../../apps/desktop/main/src/settings-ipc.cjs");
  const localRequire = createRequire(source), handlers = new Map(), module = { exports: {} };
  const settings = { mainFolder: null, globallyPaused: true, startAtLogin: false, connection: { status: "connected" } };
  const commands = [];
  vm.runInNewContext(fs.readFileSync(source, "utf8"), { module, require: (name) => {
    if (name === "electron") return { app: { getPath: () => "/state", getVersion: () => "test" }, ipcMain: { handle: (key, handler) => handlers.set(key, handler) } };
    if (name.includes("settings-repository")) return { SettingsRepository: class { async load() { return settings; } } };
    return localRequire(name);
  } });
  module.exports.registerSettingsIpc({ credentialStore: {}, syncCoordinator: {
    async setGlobalAutomaticPaused(paused) { commands.push(paused); settings.globallyPaused = paused; },
  } });
  const perform = handlers.get("docnest:settings:perform");
  assert.equal((await perform(null, { type: "setGlobalPause", paused: false })).globallyPaused, false);
  assert.equal((await perform(null, { type: "setGlobalPause", paused: true })).globallyPaused, true);
  await assert.rejects(() => perform(null, { type: "setGlobalPause", paused: "false" }));
  assert.deepEqual(commands, [false, true]);
  let api;
  const invocations = [];
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, "../../apps/desktop/preload/src/preload.cjs"), "utf8"), {
    require: () => ({ contextBridge: { exposeInMainWorld: (_name, value) => { api = value; } }, ipcRenderer: { invoke: (...args) => invocations.push(args) } }),
  });
  const command = { type: "setGlobalPause", paused: false };
  api.settings.perform(command);
  assert.deepEqual(invocations, [["docnest:settings:perform", command]]);
});

test("pausing during a real active run keeps it alive and leaves manual sync available", async () => {
  const h = harness();
  let release, calls = 0;
  const gate = new Promise((resolve) => { release = resolve; });
  h.scheduler.syncRunner = { async run({ mode }) { calls++; await gate; return { mode, outcome: "success" }; } };
  h.states.set("p0", {});
  await h.scheduler.evaluate();
  assert.equal(h.scheduler.active.size, 1);
  await h.scheduler.setGlobalAutomaticPaused(true);
  assert.equal(h.scheduler.active.size, 1);
  assert.equal((await h.read()).status, "paused");
  release(); await h.scheduler.whenIdle();
  assert.equal(calls, 1);
  await h.scheduler.requestManual("p0", "full");
  await h.scheduler.whenIdle();
  assert.equal(calls, 2);
  assert.equal((await h.read()).status, "paused");
});

test("countdowns and idle eligibility share lightweight committed metadata, including manual completion and failures", async () => {
  const settings = { connection:{status:'connected'}, mainFolder:'/mirror', globallyPaused:false,
    projects:[0,1,2].map(i=>({rootPageId:`p${i}`,relativeMirrorFolder:`p${i}`,paused:false})) };
  let reads=0, outcome='success';
  const states=new Map(settings.projects.map(p=>[p.rootPageId,committed()]));
  const coordinator=createDesktopSyncCoordinator({stateDirectory:'/state',latestRunRepository:memoryLatestRuns(),
    repository:{async load(){return settings;},async getProject(id){return settings.projects.find(p=>p.rootPageId===id);}},
    runtime:{async getCommittedState(){throw Error('expensive mirror read');},
      async getSchedulingState(id){reads++;return states.get(id);},
      async runProject({projectKey,mode}){if(outcome==='success') states.set(projectKey,committed(NOW+1000));return {mode,outcome,removalCandidates:[]};}},
    schedulerOptions:{clock:()=>NOW}});
  for(let i=0;i<20;i++) assert.equal((await coordinator.getScheduleSnapshot()).status,'running');
  assert.equal(reads,60);
  await coordinator.evaluate(); assert.equal(reads,63);
  await coordinator.runProject({projectKey:'p0',mode:'incremental'});
  assert.equal(states.get('p0').lastSuccessfulSyncAt,iso(NOW+1000));
  outcome='failed';
  await coordinator.runProject({projectKey:'p1',mode:'full'});
  assert.equal(states.get('p1').lastSuccessfulSyncAt,iso(NOW));
  settings.globallyPaused=true;
  const before=reads; assert.equal((await coordinator.getScheduleSnapshot()).status,'paused');
  assert.equal(reads,before);
  settings.globallyPaused=false;
  assert.equal((await coordinator.getScheduleSnapshot()).schedules[0].eligibleAt,NOW+I.incrementalMs);
});

for (const marker of [
  { complete: false, completedAt: iso(NOW) },
  { complete: false, completedAt: iso(NOW), successfulCompletedAt: iso(NOW - I.hierarchyMs) },
]) test("incomplete hierarchy evidence never advances successful scheduling coverage", async () => {
  const h = harness();
  h.states.set("p0", { ...committed(), lastHierarchyDiscovery: marker });
  h.scheduler.automaticNotBefore.set("p0", { refresh_hierarchy: NOW + I.failureRetryMs });
  const result = await h.read();
  assert.equal(result.schedules[1].eligibleAt, NOW + I.failureRetryMs);
  h.advance(I.failureRetryMs);
  await h.scheduler.evaluate(); await h.scheduler.whenIdle();
  assert.equal(h.scheduler.latestRuns.get("p0").job.mode, "refresh_hierarchy");
});

test("waiting project projection uses manual priority and existing fairness policy", async () => {
  const h = harness();
  h.scheduler.pending.push(
    { id: "sync-job-1", projectId: "p0", mode: "incremental", source: "automatic" },
    { id: "sync-job-2", projectId: "p0", mode: "full", source: "manual" },
  );
  assert.equal((await h.read()).projects[0].nextMode, "full");
  h.scheduler.manualStartsSinceAutomatic = h.scheduler.manualBurstLimit;
  assert.equal((await h.read()).projects[0].nextMode, "incremental");
});
