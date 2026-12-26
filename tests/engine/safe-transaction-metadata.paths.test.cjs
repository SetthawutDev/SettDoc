/*
 * Purpose: Checks safe transaction metadata.paths behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const fixtureContext = require('../helpers/safe-transaction-metadata-fixture.cjs');


fixtureContext.test("canonical user paths reject reserved metadata while explicit internal paths are accepted", () => {
  fixtureContext.assert.equal(fixtureContext.requireStorageRelativePath("pages/one/index.md"), "pages/one/index.md");
  fixtureContext.assert.equal(
    fixtureContext.requireStorageRelativePath(".docnest/transactions/tx/record.json", { internal: true }),
    ".docnest/transactions/tx/record.json",
  );
  fixtureContext.assert.throws(
    () => fixtureContext.requireStorageRelativePath(".docnest/manifest.json"),
    (error) => error.code === "RESERVED_PATH",
  );
  for (const invalid of ["pages//x", "pages/./x", "pages/../x", "pages\\x", "e\u0301.md"] ) {
    fixtureContext.assert.throws(
      () => fixtureContext.requireStorageRelativePath(invalid),
      (error) => error.code === "INVALID_PATH",
    );
  }
});


fixtureContext.test("12B1 production path has no destructive cleanup, rename fallback, or external services", async () => {
  const source = await fixtureContext.fs.readFile(
    fixtureContext.path.resolve(__dirname, "../../packages/storage/src/safe-transaction-metadata.cjs"),
    "utf8",
  );
  fixtureContext.assert.doesNotMatch(source, /\b(?:unlink|rename|copyFile)\s*\(|\.rm\s*\(/);
  fixtureContext.assert.doesNotMatch(source, /@notionhq|Keychain|security\s|\/Volumes|electron|fetch\s*\(|\.env/i);
  fixtureContext.assert.doesNotMatch(source, /safe-page-commit-intent|commitBundle|relocatePage|removeManagedPage/);
});
