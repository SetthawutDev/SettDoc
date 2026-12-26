/*
 * Purpose: Checks desktop sync coordinator behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { memoryLatestRuns } = require("../helpers/memory-latest-runs.cjs");
const { createDesktopSyncCoordinator } = require("../../apps/desktop/main/src/sync-coordinator.cjs");
const { SCHEDULER_INTERVALS } = require("../../packages/sync-core/src/sync-scheduler.cjs");

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function harness(options = {}) {
  const settings = {
    connection: { status: "connected" },
    mainFolder: "/fake/mirror",
    globallyPaused: false,
    projects: [{ rootPageId: "root-a", relativeMirrorFolder: "a", paused: false }],
    ...options.settings,
  };
  const repository = {
    async load() { return settings; },
    async getProject(key) { return settings.projects.find((project) => project.rootPageId === key) ?? null; },
    async setGlobalPause(paused) { settings.globallyPaused = paused; },
    async setProjectPause(key, paused) { (await this.getProject(key)).paused = paused; },
  };
  const calls = [];
  const stateCalls = [];
  const removals = [];
  const clock = { value: Date.parse("2026-10-01T00:00:00Z"), now() { return this.value; } };
  const timer = {
    delay: null,
    cleared: false,
    setInterval(operation, delay) { this.operation = operation; this.delay = delay; return 1; },
    clearInterval(handle) { assert.equal(handle, 1); this.cleared = true; },
  };
  const runtime = {
    async getCommittedState(key) { stateCalls.push(key); return typeof options.state === "function" ? options.state() : options.state ?? {}; },
    async runProject(input) {
      calls.push(input);
      return options.run ? options.run(input) : { mode: input.mode, outcome: "success", removalCandidates: [] };
    },
    async applyRemovalCandidate(key, candidate) {
      removals.push({ key, candidate });
      return options.remove ? options.remove(candidate) : { status: "removed" };
    },
  };
  const coordinator = createDesktopSyncCoordinator({ latestRunRepository: options.latestRunRepository ?? memoryLatestRuns(),
    stateDirectory: "/fake/state",
    repository,
    runtime,
    schedulerOptions: { clock, timer, ...options.schedulerOptions },
  });
  return { coordinator, calls, stateCalls, removals, settings, clock, timer, runtime, repository };
}

test("automatic identities use the registered rootPageId for both fields", async () => {
  const inputs = [];
  const h = harness({ schedulerOptions: { syncRunner: { async run(input) {
    inputs.push(input);
    return { mode: input.mode, outcome: "success", removalCandidates: [] };
  } } } });
  await h.coordinator.evaluate();
  await h.coordinator.whenIdle();
  assert.equal(inputs.length, 1);
  assert.equal(inputs[0].projectId, "root-a");
  assert.equal(inputs[0].rootPageId, "root-a");
  assert.equal(inputs[0].storageRoot, path.join(h.settings.mainFolder, "a"));
  assert.deepEqual(h.stateCalls, ["root-a"]);
});

test("start discovers configured connected projects and uses the scheduler timer", async () => {
  const h = harness();
  await h.coordinator.start();
  await h.coordinator.whenIdle();
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].projectKey, "root-a");
  assert.equal(h.calls[0].mode, "full");
  assert.equal(h.timer.delay, SCHEDULER_INTERVALS.evaluationMs);
  h.coordinator.stop();
  assert.equal(h.timer.cleared, true);
});

test("disconnected connection yields no automatic work", async () => {
  const h = harness({ settings: { connection: { status: "disconnected" } } });
  await h.coordinator.evaluate();
  await h.coordinator.whenIdle();
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.stateCalls, []);
});

test("missing mainFolder yields no automatic work", async () => {
  const h = harness({ settings: { mainFolder: null } });
  await h.coordinator.evaluate();
  await h.coordinator.whenIdle();
  assert.deepEqual(h.calls, []);
});

for (const scope of ["global", "project"]) {
  test(`${scope} pause clears pending automatic work without canceling the active writer`, async () => {
    const gate = deferred();
    const now = "2026-10-01T00:00:00Z";
    const h = harness({ state: { lastFullReconciliationAt: now }, run: async (input) => {
      await gate.promise;
      return { mode: input.mode, outcome: "success", removalCandidates: [] };
    } });
    await h.coordinator.evaluate();
    assert.equal(h.calls.length, 1);
    assert.equal(h.calls[0].mode, "incremental");
    if (scope === "global") await h.coordinator.setGlobalAutomaticPaused(true);
    else await h.coordinator.setProjectAutomaticPaused("root-a", true);
    assert.equal(scope === "global" ? h.settings.globallyPaused : h.settings.projects[0].paused, true);
    assert.equal(h.calls[0].signal.aborted, false);
    gate.resolve();
    await h.coordinator.whenIdle();
    h.clock.value += SCHEDULER_INTERVALS.fullMs;
    await h.coordinator.evaluate();
    await h.coordinator.whenIdle();
    assert.equal(h.calls.length, 1);
    await h.coordinator.runProject({ projectKey: "root-a", mode: "full" });
    assert.equal(h.calls.length, 2);
  });
}

test("concurrent manual and automatic requests execute separately with exact modes", async () => {
  const gate = deferred();
  const result = { mode: "full", outcome: "success", summary: { committed: 2 }, removalCandidates: [] };
  const h = harness({ run: async (input) => ({ ...await gate.promise, mode: input.mode }) });
  assert.deepEqual(h.coordinator.getProjectState("root-a"), { activity: "idle", activeMode: null, startedAt: null, progress: null, latestResult: null, maintenance: null });
  const first = h.coordinator.runProject({ projectKey: "root-a", mode: "full" });
  const second = h.coordinator.runProject({ projectKey: "root-a", mode: "incremental" });
  assert.notEqual(first, second);
  await h.coordinator.evaluate();
  assert.equal(h.calls.length, 1);
  assert.equal(h.coordinator.getProjectState("root-a").activity, "syncing");
  assert.equal(h.coordinator.getProjectState("root-a").activeMode, "full");
  gate.resolve(result);
  const final = await first;
  assert.deepEqual({ ...final, startedAt: undefined, completedAt: undefined }, { ...result, startedAt: undefined, completedAt: undefined });
  assert.equal((await second).mode, "incremental");
  await h.coordinator.whenIdle();
  assert.deepEqual(h.calls.map((call) => call.mode), ["full", "incremental", "full"]);
  assert.equal(h.coordinator.getProjectState("root-a").activity, "idle");
});

test("successful automatic Full applies each removal once and clears candidates", async () => {
  const candidates = [{ projectId: "root-a", pageId: "one" }, { projectId: "root-a", pageId: "two" }];
  const h = harness({ run: (input) => ({ mode: input.mode, outcome: "success", removalCandidates: candidates }) });
  await h.coordinator.evaluate();
  await h.coordinator.whenIdle();
  assert.deepEqual(h.removals, candidates.map((candidate) => ({ key: "root-a", candidate })));
  assert.equal(h.coordinator.getProjectState("root-a").latestResult.outcome, "success");
  assert.deepEqual(h.coordinator.getProjectState("root-a").latestResult.removalCandidates, []);
});

for (const failure of ["status", "throw"]) {
  test(`managed removal ${failure} failure produces partial_success and still attempts every candidate`, async () => {
    const candidates = [{ pageId: "bad" }, { pageId: "good" }];
    const h = harness({
      run: () => ({ mode: "full", outcome: "success", removalCandidates: candidates }),
      remove(candidate) {
        if (candidate.pageId === "good") return { status: "removed" };
        if (failure === "throw") throw new Error("removal failed");
        return { status: "retained" };
      },
    });
    const result = await h.coordinator.runProject({ projectKey: "root-a", mode: "full" });
    assert.equal(result.outcome, "partial_success");
    assert.deepEqual(result.removalCandidates, []);
    assert.equal(h.removals.length, 2);
    assert.equal(h.coordinator.getProjectState("root-a").latestResult, result);
  });
}

test("cancelProject aborts the active runtime signal and clears the active writer", async () => {
  const h = harness({ run: (input) => new Promise((resolve) => {
    input.signal.addEventListener("abort", () => resolve({ outcome: "canceled", removalCandidates: [] }), { once: true });
  }) });
  assert.equal(h.coordinator.cancelProject("root-a"), false);
  const running = h.coordinator.runProject({ projectKey: "root-a", mode: "full" });
  await new Promise(setImmediate);
  assert.equal(h.coordinator.cancelProject("root-a"), true);
  assert.equal(h.calls[0].signal.aborted, true);
  assert.equal(h.coordinator.getProjectState("root-a").activity, "canceling");
  assert.equal(h.coordinator.getProjectState("root-a").activeMode, "full");
  await running;
  assert.equal(h.coordinator.getProjectState("root-a").activity, "idle");
  assert.equal(h.coordinator.cancelProject("root-a"), false);
});

test("runtime rejection retains a failure result and allows a subsequent writer", async () => {
  const h = harness({ run: () => { throw new Error("sync failed"); } });
  await assert.rejects(h.coordinator.runProject({ projectKey: "root-a", mode: "full" }), /sync failed/);
  assert.equal(h.coordinator.getProjectState("root-a").activity, "idle");
  assert.equal(h.coordinator.getProjectState("root-a").latestResult.outcome, "failed");
  await assert.rejects(h.coordinator.runProject({ projectKey: "root-a", mode: "full" }), /sync failed/);
  assert.equal(h.calls.length, 2);
});

for (const mode of ["incremental", "refresh_hierarchy", "full"]) {
  test(`retry preserves the previous ${mode} mode, including canceled runs`, async () => {
    const h = harness({ run: (input) => ({ mode: input.mode, outcome: "canceled", removalCandidates: [] }) });
    await h.coordinator.runProject({ projectKey: "root-a", mode });
    await h.coordinator.retryProject("root-a");
    assert.deepEqual(h.calls.map((input) => input.mode), [mode, mode]);
    assert.notEqual(h.calls[0].signal, h.calls[1].signal);
  });
}

test("retry rejects missing or invalid previous modes without guessing", async () => {
  const h = harness({ run: () => ({ mode: "invalid", outcome: "failed", removalCandidates: [] }) });
  await assert.rejects(h.coordinator.retryProject("root-a"), { code: "NO_RETRY_AVAILABLE" });
  assert.equal(h.calls.length, 0);
  await h.coordinator.runProject({ projectKey: "root-a", mode: "incremental" });
  await assert.rejects(h.coordinator.retryProject("root-a"), { code: "NO_RETRY_AVAILABLE" });
  assert.equal(h.calls.length, 1);
});

test("retry without previous completion rejects while another request is active", async () => {
  const gate = deferred();
  const h = harness({ run: () => gate.promise });
  const running = h.coordinator.runProject({ projectKey: "root-a", mode: "refresh_hierarchy" });
  await assert.rejects(h.coordinator.retryProject("root-a"), { code: "NO_RETRY_AVAILABLE" });
  await new Promise(setImmediate);
  assert.equal(h.calls.length, 1);
  gate.resolve({ mode: "refresh_hierarchy", outcome: "success", removalCandidates: [] });
  await running;
});

test("sync commands accept only their exact keys", () => {
  const { validateSyncCommand } = require("../../packages/shared-contracts/src/desktop-sync.cjs");
  for (const type of ["runProject", "cancelProject", "retryProject"]) {
    const command = { type, projectKey: "root-a", ...(type === "runProject" ? { mode: "full" } : {}) };
    assert.equal(validateSyncCommand(command), command);
    assert.throws(() => validateSyncCommand({ ...command, extra: true }), TypeError);
    assert.throws(() => validateSyncCommand({ ...command, projectKey: "" }), TypeError);
  }
  assert.throws(() => validateSyncCommand({ type: "cancelProject", projectKey: "root-a", mode: "full" }), TypeError);
  assert.throws(() => validateSyncCommand({ type: "runProject", projectKey: "root-a" }), TypeError);
  assert.throws(() => validateSyncCommand({ type: "runProject", projectKey: "root-a", mode: "invalid" }), TypeError);
  assert.throws(() => validateSyncCommand({ type: "other", projectKey: "root-a" }), TypeError);
});

test("coordinator exposes only active progress and start metadata", async () => {
  const gate = deferred();
  let report;
  const h = harness({ run(input) { report = input.onProgress; return gate.promise; } });
  const pending = h.coordinator.runProject({ projectKey: "root-a", mode: "full" });
  await new Promise(setImmediate);
  const initial = h.coordinator.getProjectState("root-a");
  assert.ok(Number.isFinite(Date.parse(initial.startedAt)));
  assert.deepEqual(initial.progress, { stage: "Discovering pages…" });
  report({ completed: 17, total: 42, stage: "Synchronizing pages…" }, "full");
  assert.deepEqual(h.coordinator.getProjectState("root-a").progress, { completed: 17, total: 42, stage: "Synchronizing pages…" });
  h.coordinator.cancelProject("root-a");
  assert.deepEqual(h.coordinator.getProjectState("root-a").progress, { completed: 17, total: 42, stage: "Canceling…" });
  gate.resolve({ mode: "full", outcome: "canceled", removalCandidates: [] });
  const final = await pending;
  assert.equal(final.startedAt, initial.startedAt);
  assert.ok(Date.parse(final.completedAt) >= Date.parse(final.startedAt));
  assert.equal(h.coordinator.getProjectState("root-a").progress, null);
  report({ completed: 42, total: 42, stage: "Synchronizing pages…" });
  assert.equal(h.coordinator.getProjectState("root-a").progress, null);
});

 test("runtime progress reports the effective bootstrapped mode", async () => {
   const gate = deferred();
   const h = harness({ run(input) {
     input.onProgress({ stage: "Discovering pages…" }, "full");
     return gate.promise;
   } });
   const pending = h.coordinator.runProject({ projectKey: "root-a", mode: "incremental" });
   await new Promise(setImmediate);
   assert.equal(h.coordinator.getProjectState("root-a").activeMode, "full");
   gate.resolve({ mode: "full", outcome: "success", removalCandidates: [] });
   await pending;
 });

function committedState() {
  return {
    authoritativeHierarchy: [{ pageId: "root-a", parentPageId: null, title: "Root" }],
    lastSuccessfulSyncAt: "2026-10-01T00:00:00.000Z",
    lastFullReconciliationAt: "2026-10-01T00:00:00.000Z",
    lastHierarchyDiscovery: { complete: true, completedAt: "2026-10-01T00:00:00.000Z" },
  };
}

for (const [name, age, mode] of [
  ["recent committed state", 0, "incremental"],
  ["hierarchy due", SCHEDULER_INTERVALS.hierarchyMs, "refresh_hierarchy"],
  ["full due", SCHEDULER_INTERVALS.fullMs, "full"],
]) {
  test(`routine Sync selects ${mode} for ${name} while paused`, async () => {
    const h = harness({ state: committedState(), settings: { globallyPaused: true } });
    h.clock.value += age;
    const result = await h.coordinator.requestSync("root-a");
    assert.equal(result.mode, mode);
    assert.deepEqual(h.calls.map((call) => call.mode), [mode]);
    assert.equal(h.coordinator.getProjectState("root-a").latestResult, result);
  });
}

test("routine requests serialize committed-state selection and bootstrap full", async () => {
  const gate = deferred();
  const h = harness({ state: () => gate.promise });
  const one = h.coordinator.requestSync("root-a");
  const two = h.coordinator.requestSync("root-a");
  assert.notEqual(one, two);
  await new Promise(setImmediate);
  assert.deepEqual(h.stateCalls, ["root-a"]);
  assert.deepEqual(h.calls, []);
  gate.resolve({});
  assert.equal((await one).mode, "full");
  assert.equal((await two).mode, "full");
  assert.equal(h.calls.length, 2);
});

test("scheduled Full waits for a weaker manual writer and executes reconciliation once", async () => {
  const gate = deferred();
  const h = harness({ run: async (input) => {
    if (input.mode === "incremental") await gate.promise;
    return { mode: input.mode, outcome: "success", removalCandidates: [{ projectId: "root-a", pageId: "gone" }] };
  } });
  const manual = h.coordinator.runProject({ projectKey: "root-a", mode: "incremental" });
  await h.coordinator.evaluate();
  await h.coordinator.evaluate();
  assert.deepEqual(h.calls.map((call) => call.mode), ["incremental"]);
  gate.resolve();
  await manual;
  await h.coordinator.whenIdle();
  assert.deepEqual(h.calls.map((call) => call.mode), ["incremental", "full"]);
  assert.equal(h.removals.length, 1);
  assert.equal(h.coordinator.getProjectState("root-a").latestResult.mode, "full");
});

test("routine Sync preserves queued automatic Full after successful completion", async () => {
  const gate = deferred();
  const h = harness({ run: async (input) => {
    await gate.promise;
    return { mode: input.mode, outcome: "success", removalCandidates: [{ projectId: "root-a", pageId: "gone" }] };
  } });
  const manual = h.coordinator.requestSync("root-a");
  await h.coordinator.evaluate();
  gate.resolve();
  await manual;
  await h.coordinator.whenIdle();
  assert.equal(h.calls.length, 2);
  assert.equal(h.removals.length, 2);
});

test("cancellation during routine selection preserves cancellation and permits recovery", async () => {
  const gate = deferred();
  const h = harness({ state: () => gate.promise });
  const manual = h.coordinator.requestSync("root-a");
  await new Promise(setImmediate);
  h.coordinator.cancelProject("root-a");
  gate.resolve({});
  assert.equal((await manual).outcome, "canceled");
  assert.equal(h.calls.length, 0);
  assert.equal((await h.coordinator.requestSync("root-a")).outcome, "success");
  assert.equal(h.calls.length, 1);
});

test("routine selection failure reports failure and releases the writer", async () => {
  let failing = true;
  const h = harness({ state: () => {
    if (failing) throw Object.assign(new Error("Unavailable"), { code: "STORAGE_UNAVAILABLE" });
    return committedState();
  } });
  await assert.rejects(h.coordinator.requestSync("root-a"), { code: "STORAGE_UNAVAILABLE" });
  assert.equal(h.coordinator.getProjectState("root-a").latestResult.outcome, "failed");
  failing = false;
  assert.equal((await h.coordinator.requestSync("root-a")).outcome, "success");
});

for (const barrier of ["storage", "removal", "shutdown"]) {
  test(`routine selection remains within the ${barrier} barrier`, async () => {
    const gate = deferred();
    const h = harness({ state: () => gate.promise });
    h.runtime.beginStorageChange = h.runtime.beginProjectRemoval = () => ({ wait: async () => {}, release() {} });
    const manual = h.coordinator.requestSync("root-a");
    await new Promise(setImmediate);
    let reached = false;
    const operation = async () => { reached = true; };
    const blocking = barrier === "storage" ? h.coordinator.withStorageChange(operation)
      : barrier === "removal" ? h.coordinator.withProjectRemoval("root-a", operation) : h.coordinator.shutdown();
    await new Promise(setImmediate);
    assert.equal(reached, false);
    const code = barrier === "storage" ? "STORAGE_BUSY" : barrier === "removal" ? "PROJECT_REMOVING" : "APP_STOPPING";
    await assert.rejects(h.coordinator.requestSync("root-a"), { code });
    gate.resolve({});
    assert.equal((await manual).outcome, "canceled");
    await blocking;
    assert.equal(h.calls.length, 0);
    assert.equal(reached, barrier !== "shutdown");
  });
}

test("cancel during removal prevents later candidates and persists canceled", async () => {
  const gate = deferred();
  const h = harness({
    run: (input) => ({ mode: input.mode, outcome: "success", removalCandidates: [{ pageId: "one" }, { pageId: "two" }] }),
    remove: () => gate.promise,
  });
  const running = h.coordinator.requestSync("root-a");
  // Wait for cleanup to start without wall-clock sleeps.
  while (!h.removals.length) await new Promise(setImmediate);
  h.coordinator.cancelProject("root-a");
  gate.resolve({ status: "removed" });
  assert.equal((await running).outcome, "canceled");
  assert.equal(h.removals.length, 1);
});

for (const outcome of ["success", "partial_success", "failed", "canceled", "cleanup_failure"]) {
  test(`routine ${outcome} survives reconstruction in the existing latest-run repository`, async (t) => {
    const fs = require("node:fs/promises");
    const os = require("node:os");
    const { LatestRunRepository } = require("../../packages/storage/src/latest-run-repository.cjs");
    const stateDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-r04a-outcome-"));
    t.after(() => fs.rm(stateDirectory, { recursive: true, force: true }));
    const latestRunRepository = new LatestRunRepository({ stateDirectory });
    const h = harness({ latestRunRepository,
      run: (input) => ({ mode: input.mode, outcome: outcome === "cleanup_failure" ? "success" : outcome,
        summary: { committed: 1 }, removalCandidates: outcome === "cleanup_failure" ? [{ pageId: "gone" }] : [] }),
      remove: () => ({ status: "retained" }),
    });
    const result = await h.coordinator.requestSync("root-a");
    const restarted = createDesktopSyncCoordinator({ stateDirectory, repository: h.repository, runtime: h.runtime });
    await restarted.initialize();
    const latest = restarted.getProjectState("root-a").latestResult;
    assert.equal(latest.outcome, outcome === "cleanup_failure" ? "partial_success" : outcome);
    assert.equal(latest.summary.failed, 0);
    if (outcome === "cleanup_failure") assert.equal(latest.issues[0].kind, "cleanup");
    assert.equal(latest.mode, "full");
    assert.equal(latest.completedAt, result.completedAt);
  });
}

test("canceling Manual Incremental preserves already waiting Automatic Full", async () => {
  const gate = deferred();
  const h = harness({ run: async (input) => {
    if (input.mode === "incremental") await gate.promise;
    return { mode: input.mode, outcome: input.signal.aborted ? "canceled" : "success", removalCandidates: [] };
  } });
  const manual = h.coordinator.runProject({ projectKey: "root-a", mode: "incremental" });
  await h.coordinator.evaluate();
  h.coordinator.cancelProject("root-a");
  gate.resolve();
  assert.equal((await manual).outcome, "canceled");
  await h.coordinator.whenIdle();
  await h.coordinator.evaluate();
  await h.coordinator.whenIdle();
  assert.deepEqual(h.calls.map((call) => call.mode), ["incremental", "full"]);
  h.clock.value += SCHEDULER_INTERVALS.failureRetryMs;
  await h.coordinator.evaluate();
  await h.coordinator.whenIdle();
  assert.deepEqual(h.calls.map((call) => call.mode), ["incremental", "full"]);
});

test("Manual Full behind running Automatic Incremental keeps its exact mode", async () => {
  const gate = deferred();
  const h = harness({ state: () => ({ ...committedState(), lastSuccessfulSyncAt: "2026-09-30T23:55:00.000Z" }), run: async input => {
    if (input.mode === "incremental") await gate.promise;
    return { mode: input.mode, outcome: "success", removalCandidates: [] };
  } });
  await h.coordinator.evaluate();
  const manual = h.coordinator.runProject({ projectKey: "root-a", mode: "full" });
  await new Promise(setImmediate);
  assert.deepEqual(h.calls.map(input => input.mode), ["incremental"]);
  assert.equal(h.calls[0].signal.aborted, false);
  gate.resolve();
  assert.equal((await manual).mode, "full");
  await h.coordinator.whenIdle();
  assert.deepEqual(h.calls.map(input => input.mode), ["incremental", "full"]);
});
