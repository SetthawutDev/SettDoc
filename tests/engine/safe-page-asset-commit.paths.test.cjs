/*
 * Purpose: Checks safe page asset commit.paths behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const fixtureContext = require('../helpers/safe-page-asset-commit-fixture.cjs');


fixtureContext.test("a missing configured storage root is not recreated", async (t) => {
  const parent = await fixtureContext.temporaryStorage(t);
  const missing = fixtureContext.path.join(parent, "missing-volume");

  await fixtureContext.assert.rejects(
    fixtureContext.commitBundle(missing, fixtureContext.makeBundle()),
    (error) => error.code === "STORAGE_UNAVAILABLE",
  );
  await fixtureContext.assert.rejects(fixtureContext.fs.access(missing));
});


fixtureContext.test("symlink path escapes are rejected", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const outside = await fixtureContext.temporaryStorage(t);
  await fixtureContext.fs.mkdir(fixtureContext.path.join(root, "Architecture"), { recursive: true });
  await fixtureContext.fs.symlink(outside, fixtureContext.path.join(root, "Architecture", "assets"));

  await fixtureContext.assert.rejects(
    fixtureContext.commitBundle(root, fixtureContext.makeBundle()),
    (error) => error.code === "UNSAFE_PATH",
  );
  fixtureContext.assert.deepEqual(await fixtureContext.fs.readdir(outside), []);
});
