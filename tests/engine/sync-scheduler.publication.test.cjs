/*
 * Purpose: Checks sync scheduler.publication behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const fixtureContext = require('../helpers/sync-scheduler-fixture.cjs');


fixtureContext.test("Full removal candidates are sent only through Safe Managed Removal", async () => {
  const candidate = { pageId: "removed", evidence: { mode: "full" } };
  const context = fixtureContext.harness({
    runner: {
      async run(input) {
        context.calls.push(input);
        return fixtureContext.successful(input.mode, [candidate]);
      },
    },
  });
  await context.scheduler.requestManual("a", fixtureContext.SYNC_MODES.FULL);
  await fixtureContext.settle(context.scheduler);
  fixtureContext.assert.equal(context.removalCalls.length, 1);
  fixtureContext.assert.strictEqual(context.removalCalls[0].candidate, candidate);
  fixtureContext.assert.equal(context.scheduler.getProjectState("a").latestRun.outcome, "success");
});
