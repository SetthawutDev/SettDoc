/*
 * Purpose: Checks sync reconciliation engine.paths behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const fixtureContext = require('../helpers/sync-reconciliation-engine-fixture.cjs');


fixtureContext.test("one writer per storage root is enforced", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const records = new Map([[fixtureContext.ROOT_ID, fixtureContext.pageRecord(fixtureContext.ROOT_ID, "Project", "r1")]]);
  await fixtureContext.seedProject(root, fixtureContext.hierarchy(), records);
  let release;
  let entered;
  const enteredPromise = new Promise((resolve) => { entered = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  const firstReader = fixtureContext.fakeReader(records, {
    async onMetadata() {
      entered();
      await gate;
    },
  });
  const first = fixtureContext.engineFor({ reader: firstReader }).run(fixtureContext.request(root, fixtureContext.SYNC_MODES.INCREMENTAL));
  await enteredPromise;
  const second = await fixtureContext.engineFor({ reader: fixtureContext.fakeReader(records) })
    .run(fixtureContext.request(root, fixtureContext.SYNC_MODES.INCREMENTAL));
  release();
  const firstResult = await first;

  fixtureContext.assert.equal(firstResult.outcome, "success");
  fixtureContext.assert.equal(second.outcome, "failed");
  fixtureContext.assert.equal(second.failures[0].category, "ACTIVE_WRITER");
});
