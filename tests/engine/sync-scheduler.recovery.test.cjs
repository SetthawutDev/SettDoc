/*
 * Purpose: Checks sync scheduler.recovery behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const fixtureContext = require('../helpers/sync-scheduler-fixture.cjs');


fixtureContext.test("Pause does not cancel an active run", async () => {
  const gate = fixtureContext.deferred();
  const context = fixtureContext.harness({
    runner: { async run(input) { context.calls.push(input); return gate.promise; } },
  });
  await context.scheduler.requestManual("a", fixtureContext.SYNC_MODES.INCREMENTAL);
  await context.scheduler.setProjectAutomaticPaused("a", true);
  fixtureContext.assert.equal(context.calls[0].signal.aborted, false);
  fixtureContext.assert.equal(context.scheduler.getProjectState("a").current, "running");
  gate.resolve(fixtureContext.successful(fixtureContext.SYNC_MODES.INCREMENTAL));
  await fixtureContext.settle(context.scheduler);
  fixtureContext.assert.equal(context.scheduler.getProjectState("a").current, "paused");
});


fixtureContext.test("manual request waits and does not interrupt an active run", async () => {
  const first = fixtureContext.deferred();
  const context = fixtureContext.harness({
    runner: {
      async run(input) {
        context.calls.push(input);
        return context.calls.length === 1 ? first.promise : fixtureContext.successful(input.mode);
      },
    },
  });
  await context.scheduler.requestManual("a", fixtureContext.SYNC_MODES.INCREMENTAL);
  await context.scheduler.requestManual("a", fixtureContext.SYNC_MODES.FULL);
  fixtureContext.assert.equal(context.calls.length, 1);
  fixtureContext.assert.equal(context.calls[0].signal.aborted, false);
  first.resolve(fixtureContext.successful(fixtureContext.SYNC_MODES.INCREMENTAL));
  await fixtureContext.settle(context.scheduler);
  fixtureContext.assert.deepEqual(context.calls.map((call) => call.mode), [fixtureContext.SYNC_MODES.INCREMENTAL, fixtureContext.SYNC_MODES.FULL]);
});


fixtureContext.test("cancel signals only the target active project", async () => {
  const gates = new Map([["a", fixtureContext.deferred()], ["b", fixtureContext.deferred()]]);
  const projects = [fixtureContext.project("a"), fixtureContext.project("b")];
  const context = fixtureContext.harness({
    projects,
    maxConcurrentProjects: 2,
    runner: {
      async run(input) {
        context.calls.push(input);
        return gates.get(input.projectId).promise;
      },
    },
  });
  await context.scheduler.requestManual("a", fixtureContext.SYNC_MODES.INCREMENTAL);
  await context.scheduler.requestManual("b", fixtureContext.SYNC_MODES.INCREMENTAL);
  fixtureContext.assert.equal(context.scheduler.cancel("a"), true);
  fixtureContext.assert.equal(context.calls.find((call) => call.projectId === "a").signal.aborted, true);
  fixtureContext.assert.equal(context.calls.find((call) => call.projectId === "b").signal.aborted, false);
  gates.get("a").resolve({ outcome: "canceled", removalCandidates: [] });
  gates.get("b").resolve(fixtureContext.successful(fixtureContext.SYNC_MODES.INCREMENTAL));
  await fixtureContext.settle(context.scheduler);
});


fixtureContext.test("cancel with no active run does not fabricate canceled history", () => {
  const context = fixtureContext.harness();
  fixtureContext.assert.equal(context.scheduler.cancel("a"), false);
  fixtureContext.assert.equal(context.scheduler.getProjectState("a").latestRun, null);
});


fixtureContext.test("a later run receives a fresh cancellation context", async () => {
  const signals = [];
  const context = fixtureContext.harness({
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
        return fixtureContext.successful(input.mode);
      },
    },
  });
  await context.scheduler.requestManual("a", fixtureContext.SYNC_MODES.INCREMENTAL);
  context.scheduler.cancel("a");
  await fixtureContext.settle(context.scheduler);
  await context.scheduler.requestManual("a", fixtureContext.SYNC_MODES.INCREMENTAL);
  await fixtureContext.settle(context.scheduler);
  fixtureContext.assert.notStrictEqual(signals[0], signals[1]);
  fixtureContext.assert.equal(signals[1].aborted, false);
});


fixtureContext.test("Project A failure does not prevent eligible Project B work", async () => {
  const projects = [fixtureContext.project("a"), fixtureContext.project("b")];
  const context = fixtureContext.harness({
    projects,
    maxConcurrentProjects: 2,
    runner: {
      async run(input) {
        context.calls.push(input);
        return input.projectId === "a"
          ? { outcome: "failed", removalCandidates: [] }
          : fixtureContext.successful(input.mode);
      },
    },
  });
  await context.scheduler.requestManual("a", fixtureContext.SYNC_MODES.INCREMENTAL);
  await context.scheduler.requestManual("b", fixtureContext.SYNC_MODES.INCREMENTAL);
  await fixtureContext.settle(context.scheduler);
  fixtureContext.assert.equal(context.scheduler.getProjectState("a").latestRun.outcome, "failed");
  fixtureContext.assert.equal(context.scheduler.getProjectState("b").latestRun.outcome, "success");
});


fixtureContext.test("a canceled run is recorded as a completed run outcome", async () => {
  const context = fixtureContext.harness({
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
  await context.scheduler.requestManual("a", fixtureContext.SYNC_MODES.FULL);
  context.scheduler.cancel("a");
  await fixtureContext.settle(context.scheduler);
  fixtureContext.assert.equal(context.scheduler.getProjectState("a").latestRun.outcome, "canceled");
  fixtureContext.assert.equal(context.scheduler.getProjectState("a").current, "idle");
});


fixtureContext.test("scheduler restart derives the three cadences independently", async () => {
  const projects = [fixtureContext.project("incremental"), fixtureContext.project("hierarchy"), fixtureContext.project("full")];
  const recent = new Date(fixtureContext.START).toISOString();
  const states = new Map([
    ["incremental", {
      lastSuccessfulSyncAt: new Date(fixtureContext.START - fixtureContext.SCHEDULER_INTERVALS.incrementalMs).toISOString(),
      lastHierarchyDiscovery: { completedAt: recent, complete: true },
      lastFullReconciliationAt: recent,
    }],
    ["hierarchy", {
      lastSuccessfulSyncAt: recent,
      lastHierarchyDiscovery: {
        completedAt: new Date(fixtureContext.START - fixtureContext.SCHEDULER_INTERVALS.hierarchyMs).toISOString(),
        complete: true,
      },
      lastFullReconciliationAt: recent,
    }],
    ["full", {
      lastSuccessfulSyncAt: recent,
      lastHierarchyDiscovery: { completedAt: recent, complete: true },
      lastFullReconciliationAt: new Date(fixtureContext.START - fixtureContext.SCHEDULER_INTERVALS.fullMs).toISOString(),
    }],
  ]);
  const context = fixtureContext.harness({ projects, states });

  await context.scheduler.evaluate();
  await fixtureContext.settle(context.scheduler);

  fixtureContext.assert.deepEqual(context.calls.map((call) => `${call.projectId}:${call.mode}`), [
    "incremental:incremental",
    "hierarchy:refresh_hierarchy",
    "full:full",
  ]);
});


fixtureContext.test("removal conflict and failure are retained without bypassing Storage/Safety", async () => {
  const candidates = [{ pageId: "conflict" }, { pageId: "failure" }];
  const removalCalls = [];
  const context = fixtureContext.harness({
    runner: {
      async run(input) {
        context.calls.push(input);
        return fixtureContext.successful(input.mode, candidates);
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
  await context.scheduler.requestManual("a", fixtureContext.SYNC_MODES.FULL);
  await fixtureContext.settle(context.scheduler);
  const latest = context.scheduler.getProjectState("a").latestRun;
  fixtureContext.assert.equal(removalCalls.length, 2);
  fixtureContext.assert.equal(latest.outcome, "partial_success");
  fixtureContext.assert.deepEqual(latest.removalResults.map((item) => item.status), ["conflict", "failed"]);
  fixtureContext.assert.doesNotMatch(JSON.stringify(latest.removalResults), /private detail/);
});


fixtureContext.test("project state-read failure is isolated from other configured projects", async () => {
  const projects = [fixtureContext.project("a"), fixtureContext.project("b")];
  const states = new Map([["a", Object.assign(new Error("unavailable"), { code: "STORAGE_UNAVAILABLE" })], ["b", {}]]);
  const context = fixtureContext.harness({ projects, states });
  await context.scheduler.evaluate();
  await fixtureContext.settle(context.scheduler);
  fixtureContext.assert.deepEqual(context.calls.map((call) => call.projectId), ["b"]);
  fixtureContext.assert.equal(context.scheduler.getProjectState("a").evaluationFailure.category, "STORAGE_UNAVAILABLE");
});
