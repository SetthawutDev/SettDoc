/*
 * Purpose: Checks sync scheduler.discovery behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const fixtureContext = require('../helpers/sync-scheduler-fixture.cjs');


fixtureContext.test("internal hierarchy discovery becomes due at the fifteen-minute cadence", async () => {
  const context = fixtureContext.harness();
  context.clock.advance(fixtureContext.SCHEDULER_INTERVALS.hierarchyMs);
  await context.scheduler.evaluate();
  await fixtureContext.settle(context.scheduler);
  fixtureContext.assert.deepEqual(context.calls.map((call) => call.mode), [
    fixtureContext.SYNC_MODES.INCREMENTAL,
    fixtureContext.SYNC_MODES.REFRESH_HIERARCHY,
  ]);
  fixtureContext.assert.equal(context.scheduler.getProjectState("a").latestRun.job.source, fixtureContext.JOB_SOURCES.INTERNAL);
});


fixtureContext.test("a due Full suppresses redundant automatic Incremental and hierarchy work", async () => {
  const context = fixtureContext.harness();
  context.clock.advance(fixtureContext.SCHEDULER_INTERVALS.fullMs);
  await context.scheduler.evaluate();
  await fixtureContext.settle(context.scheduler);
  fixtureContext.assert.deepEqual(context.calls.map((call) => call.mode), [fixtureContext.SYNC_MODES.FULL]);
});


fixtureContext.test("a recent hierarchy refresh cannot postpone a due Incremental", async () => {
  const states = new Map([["a", {
    lastSuccessfulSyncAt: new Date(fixtureContext.START - fixtureContext.SCHEDULER_INTERVALS.incrementalMs).toISOString(),
    lastHierarchyDiscovery: { completedAt: new Date(fixtureContext.START).toISOString(), complete: true },
    lastFullReconciliationAt: new Date(fixtureContext.START).toISOString(),
  }]]);
  const context = fixtureContext.harness({ states });

  await context.scheduler.evaluate();
  await fixtureContext.settle(context.scheduler);

  fixtureContext.assert.deepEqual(context.calls.map((call) => call.mode), [fixtureContext.SYNC_MODES.INCREMENTAL]);
});


fixtureContext.test("Refresh Hierarchy never triggers removal execution", async () => {
  const candidate = { pageId: "unsafe", evidence: { mode: "full" } };
  const context = fixtureContext.harness({
    runner: {
      async run(input) {
        context.calls.push(input);
        return fixtureContext.successful(input.mode, [candidate]);
      },
    },
  });
  await context.scheduler.requestManual("a", fixtureContext.SYNC_MODES.REFRESH_HIERARCHY);
  await fixtureContext.settle(context.scheduler);
  fixtureContext.assert.equal(context.removalCalls.length, 0);
});
