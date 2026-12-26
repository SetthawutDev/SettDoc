/*
 * Purpose: Checks sync scheduler behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const fixtureContext = require('../helpers/sync-scheduler-fixture.cjs');


fixtureContext.test("Incremental becomes due at the five-minute cadence", async () => {
  const context = fixtureContext.harness();
  context.clock.advance(fixtureContext.SCHEDULER_INTERVALS.incrementalMs - 1);
  await context.scheduler.evaluate();
  await fixtureContext.settle(context.scheduler);
  fixtureContext.assert.equal(context.calls.length, 0);

  context.clock.advance(1);
  await context.scheduler.evaluate();
  await fixtureContext.settle(context.scheduler);
  fixtureContext.assert.deepEqual(context.calls.map((call) => call.mode), [fixtureContext.SYNC_MODES.INCREMENTAL]);
});


fixtureContext.test("Full becomes due at the twenty-four-hour cadence", async () => {
  const context = fixtureContext.harness();
  context.clock.advance(fixtureContext.SCHEDULER_INTERVALS.fullMs);
  await context.scheduler.evaluate();
  await fixtureContext.settle(context.scheduler);
  fixtureContext.assert.deepEqual(context.calls.map((call) => call.mode), [fixtureContext.SYNC_MODES.FULL]);
});


fixtureContext.test("repeated evaluation does not duplicate pending automatic jobs", async () => {
  const gate = fixtureContext.deferred();
  const context = fixtureContext.harness({
    runner: { async run(input) { context.calls.push(input); return gate.promise; } },
  });
  context.clock.advance(fixtureContext.SCHEDULER_INTERVALS.incrementalMs);
  await context.scheduler.evaluate();
  await context.scheduler.evaluate();
  await context.scheduler.evaluate();
  fixtureContext.assert.equal(context.calls.length, 1);
  fixtureContext.assert.equal(context.scheduler.getProjectState("a").queuedJobs.length, 0);
  gate.resolve(fixtureContext.successful(fixtureContext.SYNC_MODES.INCREMENTAL));
  await fixtureContext.settle(context.scheduler);
});


fixtureContext.test("Resume makes future automatic work eligible on a later evaluation", async () => {
  const context = fixtureContext.harness();
  await context.scheduler.setProjectAutomaticPaused("a", true);
  context.clock.advance(fixtureContext.SCHEDULER_INTERVALS.incrementalMs);
  await context.scheduler.evaluate();
  fixtureContext.assert.equal(context.calls.length, 0);
  await context.scheduler.setProjectAutomaticPaused("a", false);
  fixtureContext.assert.equal(context.calls.length, 0);
  await context.scheduler.evaluate();
  await fixtureContext.settle(context.scheduler);
  fixtureContext.assert.equal(context.calls.length, 1);
});


fixtureContext.test("the same project never has two concurrent active runs", async () => {
  const first = fixtureContext.deferred();
  let active = 0;
  let maximum = 0;
  const context = fixtureContext.harness({
    maxConcurrentProjects: 3,
    runner: {
      async run(input) {
        context.calls.push(input);
        active += 1;
        maximum = Math.max(maximum, active);
        const result = context.calls.length === 1 ? await first.promise : fixtureContext.successful(input.mode);
        active -= 1;
        return result;
      },
    },
  });
  await context.scheduler.requestManual("a", fixtureContext.SYNC_MODES.INCREMENTAL);
  await context.scheduler.requestManual("a", fixtureContext.SYNC_MODES.REFRESH_HIERARCHY);
  fixtureContext.assert.equal(context.calls.length, 1);
  first.resolve(fixtureContext.successful(fixtureContext.SYNC_MODES.INCREMENTAL));
  await fixtureContext.settle(context.scheduler);
  fixtureContext.assert.equal(maximum, 1);
});


fixtureContext.test("missing timestamps deterministically select one initial Full", async () => {
  const context = fixtureContext.harness({ states: new Map([["a", {}]]) });
  await context.scheduler.evaluate();
  await fixtureContext.settle(context.scheduler);
  fixtureContext.assert.deepEqual(context.calls.map((call) => call.mode), [fixtureContext.SYNC_MODES.FULL]);
});


fixtureContext.test("a failed due operation is cooled down instead of retried on every tick", async () => {
  const context = fixtureContext.harness({
    states: new Map([["a", {}]]),
    runner: {
      async run(input) {
        context.calls.push(input);
        return { outcome: "failed", removalCandidates: [] };
      },
    },
  });
  await context.scheduler.evaluate();
  await fixtureContext.settle(context.scheduler);
  await context.scheduler.evaluate();
  await fixtureContext.settle(context.scheduler);
  fixtureContext.assert.equal(context.calls.length, 1);
  context.clock.advance(fixtureContext.SCHEDULER_INTERVALS.failureRetryMs);
  await context.scheduler.evaluate();
  await fixtureContext.settle(context.scheduler);
  fixtureContext.assert.equal(context.calls.length, 2);
});
