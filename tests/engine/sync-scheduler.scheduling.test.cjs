/*
 * Purpose: Checks sync scheduler.scheduling behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const fixtureContext = require('../helpers/sync-scheduler-fixture.cjs');


fixtureContext.test("a long sleep queues one current due job instead of missed occurrences", async () => {
  const gate = fixtureContext.deferred();
  const context = fixtureContext.harness({
    runner: { async run(input) { context.calls.push(input); return gate.promise; } },
  });
  context.clock.advance(4 * fixtureContext.SCHEDULER_INTERVALS.fullMs);
  await context.scheduler.evaluate();
  await context.scheduler.evaluate();
  fixtureContext.assert.equal(context.calls.length, 1);
  fixtureContext.assert.equal(context.calls[0].mode, fixtureContext.SYNC_MODES.FULL);
  gate.resolve(fixtureContext.successful(fixtureContext.SYNC_MODES.FULL));
  await fixtureContext.settle(context.scheduler);
});


fixtureContext.test("global Pause is read from the injected persistent-state boundary", async () => {
  const pauseStateProvider = fixtureContext.fakePauseState({ globalPaused: true });
  const context = fixtureContext.harness({ pauseStateProvider });
  context.clock.advance(fixtureContext.SCHEDULER_INTERVALS.fullMs);

  await context.scheduler.evaluate();
  await fixtureContext.settle(context.scheduler);

  fixtureContext.assert.equal(context.calls.length, 0);
  fixtureContext.assert.equal(context.scheduler.getState().globalAutomaticPaused, true);
});


fixtureContext.test("project Pause is read from the injected persistent-state boundary", async () => {
  const projects = [fixtureContext.project("a"), fixtureContext.project("b")];
  const pauseStateProvider = fixtureContext.fakePauseState({ projectPaused: [["a", true]] });
  const context = fixtureContext.harness({ projects, pauseStateProvider });
  context.clock.advance(fixtureContext.SCHEDULER_INTERVALS.incrementalMs);

  await context.scheduler.evaluate();
  await fixtureContext.settle(context.scheduler);

  fixtureContext.assert.deepEqual(context.calls.map((call) => call.projectId), ["b"]);
  fixtureContext.assert.equal(context.scheduler.getProjectState("a").automaticPaused, true);
});


fixtureContext.test("pause and resume write through the authoritative boundary", async () => {
  const context = fixtureContext.harness();

  await context.scheduler.setGlobalAutomaticPaused(true);
  await context.scheduler.setProjectAutomaticPaused("a", true);
  await context.scheduler.setProjectAutomaticPaused("a", false);
  await context.scheduler.setGlobalAutomaticPaused(false);

  fixtureContext.assert.deepEqual(context.pauseStateProvider.writes, [
    { scope: "global", paused: true },
    { scope: "project", projectId: "a", paused: true },
    { scope: "project", projectId: "a", paused: false },
    { scope: "global", paused: false },
  ]);
  fixtureContext.assert.equal(context.pauseStateProvider.globalPaused, false);
  fixtureContext.assert.equal(context.pauseStateProvider.projectPaused.get("a"), false);
});


fixtureContext.test("scheduler reconstruction restores pause state from the boundary", async () => {
  const pauseStateProvider = fixtureContext.fakePauseState();
  const first = fixtureContext.harness({ pauseStateProvider });
  await first.scheduler.setProjectAutomaticPaused("a", true);

  const reconstructed = fixtureContext.harness({ pauseStateProvider });
  await reconstructed.scheduler.evaluate();

  fixtureContext.assert.equal(reconstructed.scheduler.getProjectState("a").current, "paused");
  fixtureContext.assert.equal(reconstructed.scheduler.getProjectState("a").automaticPaused, true);
});


fixtureContext.test("project pause blocks future automatic jobs without affecting another project", async () => {
  const projects = [fixtureContext.project("a"), fixtureContext.project("b")];
  const context = fixtureContext.harness({ projects });
  await context.scheduler.setProjectAutomaticPaused("a", true);
  context.clock.advance(fixtureContext.SCHEDULER_INTERVALS.incrementalMs);
  await context.scheduler.evaluate();
  await fixtureContext.settle(context.scheduler);
  fixtureContext.assert.deepEqual(context.calls.map((call) => call.projectId), ["b"]);
});


fixtureContext.test("global pause blocks future automatic jobs", async () => {
  const context = fixtureContext.harness();
  await context.scheduler.setGlobalAutomaticPaused(true);
  context.clock.advance(fixtureContext.SCHEDULER_INTERVALS.fullMs);
  await context.scheduler.evaluate();
  await fixtureContext.settle(context.scheduler);
  fixtureContext.assert.equal(context.calls.length, 0);
  fixtureContext.assert.equal(context.scheduler.getProjectState("a").current, "paused");
});


fixtureContext.test("manual synchronization remains allowed while automatic scheduling is paused", async () => {
  const context = fixtureContext.harness();
  await context.scheduler.setGlobalAutomaticPaused(true);
  await context.scheduler.requestManual("a", fixtureContext.SYNC_MODES.FULL);
  await fixtureContext.settle(context.scheduler);
  fixtureContext.assert.equal(context.calls.length, 1);
  fixtureContext.assert.equal(context.scheduler.getProjectState("a").latestRun.job.source, fixtureContext.JOB_SOURCES.MANUAL);
});


fixtureContext.test("Pause does not alter the latest completed run result", async () => {
  const context = fixtureContext.harness();
  await context.scheduler.requestManual("a", fixtureContext.SYNC_MODES.INCREMENTAL);
  await fixtureContext.settle(context.scheduler);
  const latest = context.scheduler.getProjectState("a").latestRun;
  await context.scheduler.setProjectAutomaticPaused("a", true);
  fixtureContext.assert.strictEqual(context.scheduler.getProjectState("a").latestRun, latest);
  fixtureContext.assert.equal(context.scheduler.getProjectState("a").current, "paused");
});


fixtureContext.test("manual work runs before queued lower-priority automatic work", async () => {
  const blocker = fixtureContext.deferred();
  const order = [];
  const projects = [fixtureContext.project("blocker"), fixtureContext.project("target")];
  const states = new Map([
    ["blocker", {}],
    ["target", {
      ...fixtureContext.stateAt(fixtureContext.START),
      lastSuccessfulSyncAt: new Date(fixtureContext.START - fixtureContext.SCHEDULER_INTERVALS.incrementalMs).toISOString(),
    }],
  ]);
  const context = fixtureContext.harness({
    projects,
    states,
    runner: {
      async run(input) {
        context.calls.push(input);
        order.push(`${input.projectId}:${input.mode}`);
        if (input.projectId === "blocker") return blocker.promise;
        return fixtureContext.successful(input.mode);
      },
    },
  });
  await context.scheduler.evaluate();
  await context.scheduler.requestManual("target", fixtureContext.SYNC_MODES.REFRESH_HIERARCHY);
  blocker.resolve(fixtureContext.successful(fixtureContext.SYNC_MODES.FULL));
  await fixtureContext.settle(context.scheduler);
  fixtureContext.assert.deepEqual(order, [
    "blocker:full",
    "target:refresh_hierarchy",
    "target:incremental",
  ]);
});


fixtureContext.test("equivalent pending automatic work survives a separate manual request", async () => {
  const blocker = fixtureContext.deferred();
  const projects = [fixtureContext.project("blocker"), fixtureContext.project("target")];
  const states = new Map([
    ["blocker", {}],
    ["target", {
      ...fixtureContext.stateAt(fixtureContext.START),
      lastSuccessfulSyncAt: new Date(fixtureContext.START - fixtureContext.SCHEDULER_INTERVALS.incrementalMs).toISOString(),
    }],
  ]);
  const context = fixtureContext.harness({
    projects,
    states,
    runner: {
      async run(input) {
        context.calls.push(input);
        if (input.projectId === "blocker") return blocker.promise;
        return fixtureContext.successful(input.mode);
      },
    },
  });
  await context.scheduler.evaluate();
  const job = await context.scheduler.requestManual("target", fixtureContext.SYNC_MODES.INCREMENTAL);
  fixtureContext.assert.equal(job.source, fixtureContext.JOB_SOURCES.MANUAL);
  fixtureContext.assert.equal(context.scheduler.getProjectState("target").queuedJobs.length, 2);
  blocker.resolve(fixtureContext.successful(fixtureContext.SYNC_MODES.FULL));
  await fixtureContext.settle(context.scheduler);
  fixtureContext.assert.equal(context.calls.filter((call) => call.projectId === "target").length, 2);
});


fixtureContext.test("manual bursts are bounded so automatic work is not starved", async () => {
  const blocker = fixtureContext.deferred();
  const order = [];
  const projects = [fixtureContext.project("blocker"), fixtureContext.project("automatic"), fixtureContext.project("manual-1"), fixtureContext.project("manual-2")];
  const states = new Map(projects.map((item) => [item.projectId, fixtureContext.stateAt(fixtureContext.START)]));
  states.set("blocker", {});
  states.get("automatic").lastSuccessfulSyncAt = new Date(
    fixtureContext.START - fixtureContext.SCHEDULER_INTERVALS.incrementalMs,
  ).toISOString();
  const context = fixtureContext.harness({
    projects,
    states,
    manualBurstLimit: 1,
    runner: {
      async run(input) {
        context.calls.push(input);
        order.push(input.projectId);
        if (input.projectId === "blocker") return blocker.promise;
        return fixtureContext.successful(input.mode);
      },
    },
  });
  await context.scheduler.evaluate();
  await context.scheduler.requestManual("manual-1", fixtureContext.SYNC_MODES.INCREMENTAL);
  await context.scheduler.requestManual("manual-2", fixtureContext.SYNC_MODES.INCREMENTAL);
  blocker.resolve(fixtureContext.successful(fixtureContext.SYNC_MODES.FULL));
  await fixtureContext.settle(context.scheduler);
  fixtureContext.assert.deepEqual(order, ["blocker", "manual-1", "automatic", "manual-2"]);
});


fixtureContext.test("completed outcome remains separate from queued and running state", async () => {
  const second = fixtureContext.deferred();
  const context = fixtureContext.harness({
    runner: {
      async run(input) {
        context.calls.push(input);
        return context.calls.length === 1 ? fixtureContext.successful(input.mode) : second.promise;
      },
    },
  });
  await context.scheduler.requestManual("a", fixtureContext.SYNC_MODES.INCREMENTAL);
  await fixtureContext.settle(context.scheduler);
  const latest = context.scheduler.getProjectState("a").latestRun;
  await context.scheduler.requestManual("a", fixtureContext.SYNC_MODES.FULL);
  const during = context.scheduler.getProjectState("a");
  fixtureContext.assert.equal(during.current, "running");
  fixtureContext.assert.strictEqual(during.latestRun, latest);
  second.resolve(fixtureContext.successful(fixtureContext.SYNC_MODES.FULL));
  await fixtureContext.settle(context.scheduler);
});


fixtureContext.test("a newly queued job does not erase the prior completed result", async () => {
  const blocker = fixtureContext.deferred();
  const projects = [fixtureContext.project("a"), fixtureContext.project("b")];
  const context = fixtureContext.harness({
    projects,
    runner: {
      async run(input) {
        context.calls.push(input);
        if (input.projectId === "b") return blocker.promise;
        return fixtureContext.successful(input.mode);
      },
    },
  });
  await context.scheduler.requestManual("a", fixtureContext.SYNC_MODES.INCREMENTAL);
  await fixtureContext.settle(context.scheduler);
  const latest = context.scheduler.getProjectState("a").latestRun;
  await context.scheduler.requestManual("b", fixtureContext.SYNC_MODES.INCREMENTAL);
  await context.scheduler.requestManual("a", fixtureContext.SYNC_MODES.FULL);
  fixtureContext.assert.equal(context.scheduler.getProjectState("a").current, "queued");
  fixtureContext.assert.strictEqual(context.scheduler.getProjectState("a").latestRun, latest);
  blocker.resolve(fixtureContext.successful(fixtureContext.SYNC_MODES.INCREMENTAL));
  await fixtureContext.settle(context.scheduler);
});


fixtureContext.test("a new scheduler derives due work from committed timestamps without queue history", async () => {
  const clock = fixtureContext.fakeClock(fixtureContext.START + fixtureContext.SCHEDULER_INTERVALS.hierarchyMs);
  const states = new Map([["a", fixtureContext.stateAt(fixtureContext.START)]]);
  const first = fixtureContext.harness({ clock, states });
  await first.scheduler.evaluate();
  await fixtureContext.settle(first.scheduler);
  fixtureContext.assert.deepEqual(first.calls.map((call) => call.mode), [
    fixtureContext.SYNC_MODES.INCREMENTAL,
    fixtureContext.SYNC_MODES.REFRESH_HIERARCHY,
  ]);

  const restarted = fixtureContext.harness({ clock, states });
  await restarted.scheduler.evaluate();
  await fixtureContext.settle(restarted.scheduler);
  fixtureContext.assert.deepEqual(restarted.calls.map((call) => call.mode), [
    fixtureContext.SYNC_MODES.INCREMENTAL,
    fixtureContext.SYNC_MODES.REFRESH_HIERARCHY,
  ]);
});


fixtureContext.test("the injected timer drives evaluation without real waiting", async () => {
  const timer = fixtureContext.fakeTimer();
  const context = fixtureContext.harness({ timer });
  await context.scheduler.start();
  fixtureContext.assert.equal(timer.delay, fixtureContext.SCHEDULER_INTERVALS.evaluationMs);
  context.clock.advance(fixtureContext.SCHEDULER_INTERVALS.incrementalMs);
  await timer.fire();
  await fixtureContext.settle(context.scheduler);
  fixtureContext.assert.equal(context.calls.length, 1);
  context.scheduler.stop();
  fixtureContext.assert.equal(timer.cleared, true);
});


fixtureContext.test("scheduler source contains no filesystem mutation or direct Notion access", async () => {
  const source = await fixtureContext.fs.readFile(fixtureContext.path.join(
    __dirname,
    "../../packages/sync-core/src/sync-scheduler.cjs",
  ), "utf8");
  fixtureContext.assert.doesNotMatch(source, /node:fs|writeFile|rename\(|unlink\(|\.rm\(/);
  fixtureContext.assert.doesNotMatch(source, /notion\.so|NotionClient|retrievePage|readPage|download/);
  fixtureContext.assert.match(source, /syncRunner\.run/);
  fixtureContext.assert.match(source, /removalExecutor\.applyRemovalCandidate/);
});
