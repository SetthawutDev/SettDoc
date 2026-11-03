const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

const { SYNC_MODES } = require("../../code/packages/sync-core/src/sync-engine.cjs");
const {
  JOB_SOURCES,
  SCHEDULER_INTERVALS,
  SyncScheduler,
} = require("../../code/packages/sync-core/src/sync-scheduler.cjs");

const START = Date.parse("2026-09-25T00:00:00.000Z");

function project(projectId) {
  return { projectId, rootPageId: `root-${projectId}`, storageRoot: `/mirror/${projectId}` };
}

function stateAt(value) {
  const completedAt = new Date(value).toISOString();
  return {
    lastSuccessfulSyncAt: completedAt,
    lastHierarchyDiscovery: { completedAt, complete: true },
    lastFullReconciliationAt: completedAt,
  };
}

function successful(mode, removalCandidates = []) {
  return { mode, outcome: "success", removalCandidates };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function fakeClock(value = START) {
  return {
    value,
    now() { return this.value; },
    advance(duration) { this.value += duration; },
  };
}

function fakeTimer() {
  return {
    operation: null,
    delay: null,
    cleared: false,
    setInterval(operation, delay) {
      this.operation = operation;
      this.delay = delay;
      return 1;
    },
    clearInterval(handle) {
      assert.equal(handle, 1);
      this.cleared = true;
    },
    fire() {
      return this.operation();
    },
  };
}

function fakePauseState(options = {}) {
  return {
    globalPaused: options.globalPaused === true,
    projectPaused: new Map(options.projectPaused || []),
    writes: [],
    async getGlobalAutomaticPaused() {
      return this.globalPaused;
    },
    async getProjectAutomaticPaused(projectId) {
      return this.projectPaused.get(projectId) === true;
    },
    async setGlobalAutomaticPaused(paused) {
      this.writes.push({ scope: "global", paused });
      this.globalPaused = paused;
    },
    async setProjectAutomaticPaused(projectId, paused) {
      this.writes.push({ scope: "project", projectId, paused });
      this.projectPaused.set(projectId, paused);
    },
  };
}

function harness(options = {}) {
  const clock = options.clock || fakeClock();
  const projects = options.projects || [project("a")];
  const states = options.states || new Map(projects.map((item) => [item.projectId, stateAt(clock.now())]));
  const calls = [];
  const removalCalls = [];
  const provider = options.projectProvider || {
    async listProjects() { return projects; },
    async getCommittedState(item) {
      const value = states.get(item.projectId);
      if (value instanceof Error) throw value;
      return value;
    },
  };
  const runner = options.runner || {
    async run(input) {
      calls.push(input);
      return successful(input.mode);
    },
  };
  const removalExecutor = options.removalExecutor || {
    async applyRemovalCandidate(input) {
      removalCalls.push(input);
      return { status: "removed", pageId: input.candidate.pageId };
    },
  };
  const pauseStateProvider = options.pauseStateProvider || fakePauseState();
  const scheduler = new SyncScheduler({
    syncRunner: runner,
    projectProvider: provider,
    pauseStateProvider,
    removalExecutor,
    clock,
    timer: options.timer || fakeTimer(),
    maxConcurrentProjects: options.maxConcurrentProjects,
    manualBurstLimit: options.manualBurstLimit,
  });
  return {
    scheduler,
    clock,
    projects,
    states,
    calls,
    removalCalls,
    runner,
    provider,
    pauseStateProvider,
  };
}

async function settle(scheduler) {
  await scheduler.whenIdle();
  await Promise.resolve();
}

test("Incremental becomes due at the five-minute cadence", async () => {
  const context = harness();
  context.clock.advance(SCHEDULER_INTERVALS.incrementalMs - 1);
  await context.scheduler.evaluate();
  await settle(context.scheduler);
  assert.equal(context.calls.length, 0);

  context.clock.advance(1);
  await context.scheduler.evaluate();
  await settle(context.scheduler);
  assert.deepEqual(context.calls.map((call) => call.mode), [SYNC_MODES.INCREMENTAL]);
});

test("internal hierarchy discovery becomes due at the fifteen-minute cadence", async () => {
  const context = harness();
  context.clock.advance(SCHEDULER_INTERVALS.hierarchyMs);
  await context.scheduler.evaluate();
  await settle(context.scheduler);
  assert.deepEqual(context.calls.map((call) => call.mode), [
    SYNC_MODES.INCREMENTAL,
    SYNC_MODES.REFRESH_HIERARCHY,
  ]);
  assert.equal(context.scheduler.getProjectState("a").latestRun.job.source, JOB_SOURCES.INTERNAL);
});

test("Full becomes due at the twenty-four-hour cadence", async () => {
  const context = harness();
  context.clock.advance(SCHEDULER_INTERVALS.fullMs);
  await context.scheduler.evaluate();
  await settle(context.scheduler);
  assert.deepEqual(context.calls.map((call) => call.mode), [SYNC_MODES.FULL]);
});

test("repeated evaluation does not duplicate pending automatic jobs", async () => {
  const gate = deferred();
  const context = harness({
    runner: { async run(input) { context.calls.push(input); return gate.promise; } },
  });
  context.clock.advance(SCHEDULER_INTERVALS.incrementalMs);
  await context.scheduler.evaluate();
  await context.scheduler.evaluate();
  await context.scheduler.evaluate();
  assert.equal(context.calls.length, 1);
  assert.equal(context.scheduler.getProjectState("a").queuedJobs.length, 0);
  gate.resolve(successful(SYNC_MODES.INCREMENTAL));
  await settle(context.scheduler);
});

test("a long sleep queues one current due job instead of missed occurrences", async () => {
  const gate = deferred();
  const context = harness({
    runner: { async run(input) { context.calls.push(input); return gate.promise; } },
  });
  context.clock.advance(4 * SCHEDULER_INTERVALS.fullMs);
  await context.scheduler.evaluate();
  await context.scheduler.evaluate();
  assert.equal(context.calls.length, 1);
  assert.equal(context.calls[0].mode, SYNC_MODES.FULL);
  gate.resolve(successful(SYNC_MODES.FULL));
  await settle(context.scheduler);
});

test("a due Full suppresses redundant automatic Incremental and hierarchy work", async () => {
  const context = harness();
  context.clock.advance(SCHEDULER_INTERVALS.fullMs);
  await context.scheduler.evaluate();
  await settle(context.scheduler);
  assert.deepEqual(context.calls.map((call) => call.mode), [SYNC_MODES.FULL]);
});

test("global Pause is read from the injected persistent-state boundary", async () => {
  const pauseStateProvider = fakePauseState({ globalPaused: true });
  const context = harness({ pauseStateProvider });
  context.clock.advance(SCHEDULER_INTERVALS.fullMs);

  await context.scheduler.evaluate();
  await settle(context.scheduler);

  assert.equal(context.calls.length, 0);
  assert.equal(context.scheduler.getState().globalAutomaticPaused, true);
});

test("project Pause is read from the injected persistent-state boundary", async () => {
  const projects = [project("a"), project("b")];
  const pauseStateProvider = fakePauseState({ projectPaused: [["a", true]] });
  const context = harness({ projects, pauseStateProvider });
  context.clock.advance(SCHEDULER_INTERVALS.incrementalMs);

  await context.scheduler.evaluate();
  await settle(context.scheduler);

  assert.deepEqual(context.calls.map((call) => call.projectId), ["b"]);
  assert.equal(context.scheduler.getProjectState("a").automaticPaused, true);
});

test("pause and resume write through the authoritative boundary", async () => {
  const context = harness();

  await context.scheduler.setGlobalAutomaticPaused(true);
  await context.scheduler.setProjectAutomaticPaused("a", true);
  await context.scheduler.setProjectAutomaticPaused("a", false);
  await context.scheduler.setGlobalAutomaticPaused(false);

  assert.deepEqual(context.pauseStateProvider.writes, [
    { scope: "global", paused: true },
    { scope: "project", projectId: "a", paused: true },
    { scope: "project", projectId: "a", paused: false },
    { scope: "global", paused: false },
  ]);
  assert.equal(context.pauseStateProvider.globalPaused, false);
  assert.equal(context.pauseStateProvider.projectPaused.get("a"), false);
});

test("scheduler reconstruction restores pause state from the boundary", async () => {
  const pauseStateProvider = fakePauseState();
  const first = harness({ pauseStateProvider });
  await first.scheduler.setProjectAutomaticPaused("a", true);

  const reconstructed = harness({ pauseStateProvider });
  await reconstructed.scheduler.evaluate();

  assert.equal(reconstructed.scheduler.getProjectState("a").current, "paused");
  assert.equal(reconstructed.scheduler.getProjectState("a").automaticPaused, true);
});

test("project pause blocks future automatic jobs without affecting another project", async () => {
  const projects = [project("a"), project("b")];
  const context = harness({ projects });
  await context.scheduler.setProjectAutomaticPaused("a", true);
  context.clock.advance(SCHEDULER_INTERVALS.incrementalMs);
  await context.scheduler.evaluate();
  await settle(context.scheduler);
  assert.deepEqual(context.calls.map((call) => call.projectId), ["b"]);
});

test("global pause blocks future automatic jobs", async () => {
  const context = harness();
  await context.scheduler.setGlobalAutomaticPaused(true);
  context.clock.advance(SCHEDULER_INTERVALS.fullMs);
  await context.scheduler.evaluate();
  await settle(context.scheduler);
  assert.equal(context.calls.length, 0);
  assert.equal(context.scheduler.getProjectState("a").current, "paused");
});

test("Pause does not cancel an active run", async () => {
  const gate = deferred();
  const context = harness({
    runner: { async run(input) { context.calls.push(input); return gate.promise; } },
  });
  await context.scheduler.requestManual("a", SYNC_MODES.INCREMENTAL);
  await context.scheduler.setProjectAutomaticPaused("a", true);
  assert.equal(context.calls[0].signal.aborted, false);
  assert.equal(context.scheduler.getProjectState("a").current, "running");
  gate.resolve(successful(SYNC_MODES.INCREMENTAL));
  await settle(context.scheduler);
  assert.equal(context.scheduler.getProjectState("a").current, "paused");
});

test("manual synchronization remains allowed while automatic scheduling is paused", async () => {
  const context = harness();
  await context.scheduler.setGlobalAutomaticPaused(true);
  await context.scheduler.requestManual("a", SYNC_MODES.FULL);
  await settle(context.scheduler);
  assert.equal(context.calls.length, 1);
  assert.equal(context.scheduler.getProjectState("a").latestRun.job.source, JOB_SOURCES.MANUAL);
});

test("Resume makes future automatic work eligible on a later evaluation", async () => {
  const context = harness();
  await context.scheduler.setProjectAutomaticPaused("a", true);
  context.clock.advance(SCHEDULER_INTERVALS.incrementalMs);
  await context.scheduler.evaluate();
  assert.equal(context.calls.length, 0);
  await context.scheduler.setProjectAutomaticPaused("a", false);
  assert.equal(context.calls.length, 0);
  await context.scheduler.evaluate();
  await settle(context.scheduler);
  assert.equal(context.calls.length, 1);
});

test("Pause does not alter the latest completed run result", async () => {
  const context = harness();
  await context.scheduler.requestManual("a", SYNC_MODES.INCREMENTAL);
  await settle(context.scheduler);
  const latest = context.scheduler.getProjectState("a").latestRun;
  await context.scheduler.setProjectAutomaticPaused("a", true);
  assert.strictEqual(context.scheduler.getProjectState("a").latestRun, latest);
  assert.equal(context.scheduler.getProjectState("a").current, "paused");
});

test("manual work runs before queued lower-priority automatic work", async () => {
  const blocker = deferred();
  const order = [];
  const projects = [project("blocker"), project("target")];
  const states = new Map([
    ["blocker", {}],
    ["target", {
      ...stateAt(START),
      lastSuccessfulSyncAt: new Date(START - SCHEDULER_INTERVALS.incrementalMs).toISOString(),
    }],
  ]);
  const context = harness({
    projects,
    states,
    runner: {
      async run(input) {
        context.calls.push(input);
        order.push(`${input.projectId}:${input.mode}`);
        if (input.projectId === "blocker") return blocker.promise;
        return successful(input.mode);
      },
    },
  });
  await context.scheduler.evaluate();
  await context.scheduler.requestManual("target", SYNC_MODES.REFRESH_HIERARCHY);
  blocker.resolve(successful(SYNC_MODES.FULL));
  await settle(context.scheduler);
  assert.deepEqual(order, [
    "blocker:full",
    "target:refresh_hierarchy",
    "target:incremental",
  ]);
});

test("manual request waits and does not interrupt an active run", async () => {
  const first = deferred();
  const context = harness({
    runner: {
      async run(input) {
        context.calls.push(input);
        return context.calls.length === 1 ? first.promise : successful(input.mode);
      },
    },
  });
  await context.scheduler.requestManual("a", SYNC_MODES.INCREMENTAL);
  await context.scheduler.requestManual("a", SYNC_MODES.FULL);
  assert.equal(context.calls.length, 1);
  assert.equal(context.calls[0].signal.aborted, false);
  first.resolve(successful(SYNC_MODES.INCREMENTAL));
  await settle(context.scheduler);
  assert.deepEqual(context.calls.map((call) => call.mode), [SYNC_MODES.INCREMENTAL, SYNC_MODES.FULL]);
});

test("equivalent pending automatic work survives a separate manual request", async () => {
  const blocker = deferred();
  const projects = [project("blocker"), project("target")];
  const states = new Map([
    ["blocker", {}],
    ["target", {
      ...stateAt(START),
      lastSuccessfulSyncAt: new Date(START - SCHEDULER_INTERVALS.incrementalMs).toISOString(),
    }],
  ]);
  const context = harness({
    projects,
    states,
    runner: {
      async run(input) {
        context.calls.push(input);
        if (input.projectId === "blocker") return blocker.promise;
        return successful(input.mode);
      },
    },
  });
  await context.scheduler.evaluate();
  const job = await context.scheduler.requestManual("target", SYNC_MODES.INCREMENTAL);
  assert.equal(job.source, JOB_SOURCES.MANUAL);
  assert.equal(context.scheduler.getProjectState("target").queuedJobs.length, 2);
  blocker.resolve(successful(SYNC_MODES.FULL));
  await settle(context.scheduler);
  assert.equal(context.calls.filter((call) => call.projectId === "target").length, 2);
});

test("manual bursts are bounded so automatic work is not starved", async () => {
  const blocker = deferred();
  const order = [];
  const projects = [project("blocker"), project("automatic"), project("manual-1"), project("manual-2")];
  const states = new Map(projects.map((item) => [item.projectId, stateAt(START)]));
  states.set("blocker", {});
  states.get("automatic").lastSuccessfulSyncAt = new Date(
    START - SCHEDULER_INTERVALS.incrementalMs,
  ).toISOString();
  const context = harness({
    projects,
    states,
    manualBurstLimit: 1,
    runner: {
      async run(input) {
        context.calls.push(input);
        order.push(input.projectId);
        if (input.projectId === "blocker") return blocker.promise;
        return successful(input.mode);
      },
    },
  });
  await context.scheduler.evaluate();
  await context.scheduler.requestManual("manual-1", SYNC_MODES.INCREMENTAL);
  await context.scheduler.requestManual("manual-2", SYNC_MODES.INCREMENTAL);
  blocker.resolve(successful(SYNC_MODES.FULL));
  await settle(context.scheduler);
  assert.deepEqual(order, ["blocker", "manual-1", "automatic", "manual-2"]);
});

test("cancel signals only the target active project", async () => {
  const gates = new Map([["a", deferred()], ["b", deferred()]]);
  const projects = [project("a"), project("b")];
  const context = harness({
    projects,
    maxConcurrentProjects: 2,
    runner: {
      async run(input) {
        context.calls.push(input);
        return gates.get(input.projectId).promise;
      },
    },
  });
  await context.scheduler.requestManual("a", SYNC_MODES.INCREMENTAL);
  await context.scheduler.requestManual("b", SYNC_MODES.INCREMENTAL);
  assert.equal(context.scheduler.cancel("a"), true);
  assert.equal(context.calls.find((call) => call.projectId === "a").signal.aborted, true);
  assert.equal(context.calls.find((call) => call.projectId === "b").signal.aborted, false);
  gates.get("a").resolve({ outcome: "canceled", removalCandidates: [] });
  gates.get("b").resolve(successful(SYNC_MODES.INCREMENTAL));
  await settle(context.scheduler);
});

test("cancel with no active run does not fabricate canceled history", () => {
  const context = harness();
  assert.equal(context.scheduler.cancel("a"), false);
  assert.equal(context.scheduler.getProjectState("a").latestRun, null);
});

test("a later run receives a fresh cancellation context", async () => {
  const signals = [];
  const context = harness({
    runner: {
      async run(input) {
        context.calls.push(input);
        signals.push(input.signal);
        if (signals.length === 1) {
          return new Promise((resolve) => input.signal.addEventListener(
            "abort",
            () => resolve({ outcome: "canceled", removalCandidates: [] }),
            { once: true },
          ));
        }
        return successful(input.mode);
      },
    },
  });
  await context.scheduler.requestManual("a", SYNC_MODES.INCREMENTAL);
  context.scheduler.cancel("a");
  await settle(context.scheduler);
  await context.scheduler.requestManual("a", SYNC_MODES.INCREMENTAL);
  await settle(context.scheduler);
  assert.notStrictEqual(signals[0], signals[1]);
  assert.equal(signals[1].aborted, false);
});

test("Project A failure does not prevent eligible Project B work", async () => {
  const projects = [project("a"), project("b")];
  const context = harness({
    projects,
    maxConcurrentProjects: 2,
    runner: {
      async run(input) {
        context.calls.push(input);
        return input.projectId === "a"
          ? { outcome: "failed", removalCandidates: [] }
          : successful(input.mode);
      },
    },
  });
  await context.scheduler.requestManual("a", SYNC_MODES.INCREMENTAL);
  await context.scheduler.requestManual("b", SYNC_MODES.INCREMENTAL);
  await settle(context.scheduler);
  assert.equal(context.scheduler.getProjectState("a").latestRun.outcome, "failed");
  assert.equal(context.scheduler.getProjectState("b").latestRun.outcome, "success");
});

test("the same project never has two concurrent active runs", async () => {
  const first = deferred();
  let active = 0;
  let maximum = 0;
  const context = harness({
    maxConcurrentProjects: 3,
    runner: {
      async run(input) {
        context.calls.push(input);
        active += 1;
        maximum = Math.max(maximum, active);
        const result = context.calls.length === 1 ? await first.promise : successful(input.mode);
        active -= 1;
        return result;
      },
    },
  });
  await context.scheduler.requestManual("a", SYNC_MODES.INCREMENTAL);
  await context.scheduler.requestManual("a", SYNC_MODES.REFRESH_HIERARCHY);
  assert.equal(context.calls.length, 1);
  first.resolve(successful(SYNC_MODES.INCREMENTAL));
  await settle(context.scheduler);
  assert.equal(maximum, 1);
});

test("completed outcome remains separate from queued and running state", async () => {
  const second = deferred();
  const context = harness({
    runner: {
      async run(input) {
        context.calls.push(input);
        return context.calls.length === 1 ? successful(input.mode) : second.promise;
      },
    },
  });
  await context.scheduler.requestManual("a", SYNC_MODES.INCREMENTAL);
  await settle(context.scheduler);
  const latest = context.scheduler.getProjectState("a").latestRun;
  await context.scheduler.requestManual("a", SYNC_MODES.FULL);
  const during = context.scheduler.getProjectState("a");
  assert.equal(during.current, "running");
  assert.strictEqual(during.latestRun, latest);
  second.resolve(successful(SYNC_MODES.FULL));
  await settle(context.scheduler);
});

test("a canceled run is recorded as a completed run outcome", async () => {
  const context = harness({
    runner: {
      async run(input) {
        context.calls.push(input);
        return new Promise((resolve) => input.signal.addEventListener(
          "abort",
          () => resolve({ outcome: "canceled", removalCandidates: [] }),
          { once: true },
        ));
      },
    },
  });
  await context.scheduler.requestManual("a", SYNC_MODES.FULL);
  context.scheduler.cancel("a");
  await settle(context.scheduler);
  assert.equal(context.scheduler.getProjectState("a").latestRun.outcome, "canceled");
  assert.equal(context.scheduler.getProjectState("a").current, "idle");
});

test("a newly queued job does not erase the prior completed result", async () => {
  const blocker = deferred();
  const projects = [project("a"), project("b")];
  const context = harness({
    projects,
    runner: {
      async run(input) {
        context.calls.push(input);
        if (input.projectId === "b") return blocker.promise;
        return successful(input.mode);
      },
    },
  });
  await context.scheduler.requestManual("a", SYNC_MODES.INCREMENTAL);
  await settle(context.scheduler);
  const latest = context.scheduler.getProjectState("a").latestRun;
  await context.scheduler.requestManual("b", SYNC_MODES.INCREMENTAL);
  await context.scheduler.requestManual("a", SYNC_MODES.FULL);
  assert.equal(context.scheduler.getProjectState("a").current, "queued");
  assert.strictEqual(context.scheduler.getProjectState("a").latestRun, latest);
  blocker.resolve(successful(SYNC_MODES.INCREMENTAL));
  await settle(context.scheduler);
});

test("a new scheduler derives due work from committed timestamps without queue history", async () => {
  const clock = fakeClock(START + SCHEDULER_INTERVALS.hierarchyMs);
  const states = new Map([["a", stateAt(START)]]);
  const first = harness({ clock, states });
  await first.scheduler.evaluate();
  await settle(first.scheduler);
  assert.deepEqual(first.calls.map((call) => call.mode), [
    SYNC_MODES.INCREMENTAL,
    SYNC_MODES.REFRESH_HIERARCHY,
  ]);

  const restarted = harness({ clock, states });
  await restarted.scheduler.evaluate();
  await settle(restarted.scheduler);
  assert.deepEqual(restarted.calls.map((call) => call.mode), [
    SYNC_MODES.INCREMENTAL,
    SYNC_MODES.REFRESH_HIERARCHY,
  ]);
});

test("a recent hierarchy refresh cannot postpone a due Incremental", async () => {
  const states = new Map([["a", {
    lastSuccessfulSyncAt: new Date(START - SCHEDULER_INTERVALS.incrementalMs).toISOString(),
    lastHierarchyDiscovery: { completedAt: new Date(START).toISOString(), complete: true },
    lastFullReconciliationAt: new Date(START).toISOString(),
  }]]);
  const context = harness({ states });

  await context.scheduler.evaluate();
  await settle(context.scheduler);

  assert.deepEqual(context.calls.map((call) => call.mode), [SYNC_MODES.INCREMENTAL]);
});

test("scheduler restart derives the three cadences independently", async () => {
  const projects = [project("incremental"), project("hierarchy"), project("full")];
  const recent = new Date(START).toISOString();
  const states = new Map([
    ["incremental", {
      lastSuccessfulSyncAt: new Date(START - SCHEDULER_INTERVALS.incrementalMs).toISOString(),
      lastHierarchyDiscovery: { completedAt: recent, complete: true },
      lastFullReconciliationAt: recent,
    }],
    ["hierarchy", {
      lastSuccessfulSyncAt: recent,
      lastHierarchyDiscovery: {
        completedAt: new Date(START - SCHEDULER_INTERVALS.hierarchyMs).toISOString(),
        complete: true,
      },
      lastFullReconciliationAt: recent,
    }],
    ["full", {
      lastSuccessfulSyncAt: recent,
      lastHierarchyDiscovery: { completedAt: recent, complete: true },
      lastFullReconciliationAt: new Date(START - SCHEDULER_INTERVALS.fullMs).toISOString(),
    }],
  ]);
  const context = harness({ projects, states });

  await context.scheduler.evaluate();
  await settle(context.scheduler);

  assert.deepEqual(context.calls.map((call) => `${call.projectId}:${call.mode}`), [
    "incremental:incremental",
    "hierarchy:refresh_hierarchy",
    "full:full",
  ]);
});

test("missing timestamps deterministically select one initial Full", async () => {
  const context = harness({ states: new Map([["a", {}]]) });
  await context.scheduler.evaluate();
  await settle(context.scheduler);
  assert.deepEqual(context.calls.map((call) => call.mode), [SYNC_MODES.FULL]);
});

test("a failed due operation is cooled down instead of retried on every tick", async () => {
  const context = harness({
    states: new Map([["a", {}]]),
    runner: {
      async run(input) {
        context.calls.push(input);
        return { outcome: "failed", removalCandidates: [] };
      },
    },
  });
  await context.scheduler.evaluate();
  await settle(context.scheduler);
  await context.scheduler.evaluate();
  await settle(context.scheduler);
  assert.equal(context.calls.length, 1);
  context.clock.advance(SCHEDULER_INTERVALS.failureRetryMs);
  await context.scheduler.evaluate();
  await settle(context.scheduler);
  assert.equal(context.calls.length, 2);
});

test("Full removal candidates are sent only through Safe Managed Removal", async () => {
  const candidate = { pageId: "removed", evidence: { mode: "full" } };
  const context = harness({
    runner: {
      async run(input) {
        context.calls.push(input);
        return successful(input.mode, [candidate]);
      },
    },
  });
  await context.scheduler.requestManual("a", SYNC_MODES.FULL);
  await settle(context.scheduler);
  assert.equal(context.removalCalls.length, 1);
  assert.strictEqual(context.removalCalls[0].candidate, candidate);
  assert.equal(context.scheduler.getProjectState("a").latestRun.outcome, "success");
});

test("Refresh Hierarchy never triggers removal execution", async () => {
  const candidate = { pageId: "unsafe", evidence: { mode: "full" } };
  const context = harness({
    runner: {
      async run(input) {
        context.calls.push(input);
        return successful(input.mode, [candidate]);
      },
    },
  });
  await context.scheduler.requestManual("a", SYNC_MODES.REFRESH_HIERARCHY);
  await settle(context.scheduler);
  assert.equal(context.removalCalls.length, 0);
});

test("removal conflict and failure are retained without bypassing Storage/Safety", async () => {
  const candidates = [{ pageId: "conflict" }, { pageId: "failure" }];
  const removalCalls = [];
  const context = harness({
    runner: {
      async run(input) {
        context.calls.push(input);
        return successful(input.mode, candidates);
      },
    },
    removalExecutor: {
      async applyRemovalCandidate(input) {
        removalCalls.push(input);
        if (input.candidate.pageId === "failure") {
          throw Object.assign(new Error("private detail"), { code: "REMOVAL_FAILED" });
        }
        return { status: "conflict", reason: "unexpected_local_edit" };
      },
    },
  });
  await context.scheduler.requestManual("a", SYNC_MODES.FULL);
  await settle(context.scheduler);
  const latest = context.scheduler.getProjectState("a").latestRun;
  assert.equal(removalCalls.length, 2);
  assert.equal(latest.outcome, "partial_success");
  assert.deepEqual(latest.removalResults.map((item) => item.status), ["conflict", "failed"]);
  assert.doesNotMatch(JSON.stringify(latest.removalResults), /private detail/);
});

test("project state-read failure is isolated from other configured projects", async () => {
  const projects = [project("a"), project("b")];
  const states = new Map([["a", Object.assign(new Error("unavailable"), { code: "STORAGE_UNAVAILABLE" })], ["b", {}]]);
  const context = harness({ projects, states });
  await context.scheduler.evaluate();
  await settle(context.scheduler);
  assert.deepEqual(context.calls.map((call) => call.projectId), ["b"]);
  assert.equal(context.scheduler.getProjectState("a").evaluationFailure.category, "STORAGE_UNAVAILABLE");
});

test("the injected timer drives evaluation without real waiting", async () => {
  const timer = fakeTimer();
  const context = harness({ timer });
  await context.scheduler.start();
  assert.equal(timer.delay, SCHEDULER_INTERVALS.evaluationMs);
  context.clock.advance(SCHEDULER_INTERVALS.incrementalMs);
  await timer.fire();
  await settle(context.scheduler);
  assert.equal(context.calls.length, 1);
  context.scheduler.stop();
  assert.equal(timer.cleared, true);
});

test("scheduler source contains no filesystem mutation or direct Notion access", async () => {
  const source = await fs.readFile(path.join(
    __dirname,
    "../../code/packages/sync-core/src/sync-scheduler.cjs",
  ), "utf8");
  assert.doesNotMatch(source, /node:fs|writeFile|rename\(|unlink\(|\.rm\(/);
  assert.doesNotMatch(source, /notion\.so|NotionClient|retrievePage|readPage|download/);
  assert.match(source, /syncRunner\.run/);
  assert.match(source, /removalExecutor\.applyRemovalCandidate/);
});
