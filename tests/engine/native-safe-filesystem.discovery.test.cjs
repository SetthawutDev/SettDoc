/*
 * Purpose: Checks native safe filesystem.discovery behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const fixtureContext = require('../helpers/native-safe-filesystem-fixture.cjs');


fixtureContext.test("child exit after namespace mutation but before response is unknown", async (t) => {
  const root = await fixtureContext.createSyntheticRoot(t);
  await fixtureContext.fs.writeFile(fixtureContext.path.join(root, "candidate.md"), "candidate bytes");
  const safeFs = fixtureContext.createSafeFilesystem(root, {
    async execute() {
      await fixtureContext.fs.rename(fixtureContext.path.join(root, "candidate.md"), fixtureContext.path.join(root, "target.md"));
      throw new fixtureContext.SafeFilesystemExecutionError(true);
    },
  });

  await fixtureContext.captureSafeFilesystemError(
    safeFs.publishExclusive("candidate.md", "target.md"),
    fixtureContext.SAFE_FILESYSTEM_ERROR_CODES.OPERATION_FAILED,
    { mutationState: "unknown", durability: "unknown" },
  );
  fixtureContext.assert.equal(await fixtureContext.fs.readFile(fixtureContext.path.join(root, "target.md"), "utf8"), "candidate bytes");
});
