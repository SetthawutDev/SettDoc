/*
 * Purpose: Checks native safe filesystem.recovery behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const fixtureContext = require('../helpers/native-safe-filesystem-fixture.cjs');


fixtureContext.test("real spawn failure is proven not_applied by the command executor", async (t) => {
  const root = await fixtureContext.createSyntheticRoot(t);
  const missingHelper = fixtureContext.path.join(root, "missing-native-helper");
  const safeFs = new fixtureContext.MacOSSafeFilesystem({
    rootPath: root,
    helperExecutable: missingHelper,
    executor: fixtureContext.createSafeFilesystemCommandExecutor(missingHelper),
  });

  await fixtureContext.captureSafeFilesystemError(
    safeFs.publishExclusive("candidate.md", "target.md"),
    fixtureContext.SAFE_FILESYSTEM_ERROR_CODES.OPERATION_FAILED,
    { mutationState: "not_applied", durability: "not_attempted" },
  );
});


fixtureContext.test("output-bound protocol failure for a mutation is unknown", async () => {
  const safeFs = fixtureContext.createSafeFilesystem("/synthetic/root", {
    async execute() {
      return {
        exitCode: 1,
        stdout: "x".repeat(fixtureContext.MAX_SAFE_FILESYSTEM_OUTPUT_BYTES + 1),
        stderr: "",
      };
    },
  });
  await fixtureContext.captureSafeFilesystemError(
    safeFs.publishExclusive("candidate.md", "target.md"),
    fixtureContext.SAFE_FILESYSTEM_ERROR_CODES.OPERATION_FAILED,
    { mutationState: "unknown", durability: "unknown" },
  );
});


fixtureContext.test("post-mutation durability failure remains applied and is not downgraded", async (t) => {
  const root = await fixtureContext.createSyntheticRoot(t);
  await fixtureContext.fs.writeFile(fixtureContext.path.join(root, "candidate.md"), "candidate bytes");
  const safeFs = fixtureContext.createSafeFilesystem(root, {
    async execute(request) {
      return fixtureContext.runNative(request.args, {
        env: { DOCNEST_SAFEFS_TEST_FSYNC_ERRNO: "EIO" },
      });
    },
  });

  await fixtureContext.captureSafeFilesystemError(
    safeFs.publishExclusive("candidate.md", "target.md"),
    fixtureContext.SAFE_FILESYSTEM_ERROR_CODES.OPERATION_FAILED,
    { mutationState: "applied", durability: "failed" },
  );
  fixtureContext.assert.equal(await fixtureContext.fs.readFile(fixtureContext.path.join(root, "target.md"), "utf8"), "candidate bytes");
});
