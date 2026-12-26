/*
 * Purpose: Checks native safe filesystem behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const fixtureContext = require('../helpers/native-safe-filesystem-fixture.cjs');


fixtureContext.test("capability check reports only proven and explicitly unknown capabilities", async (t) => {
  const root = await fixtureContext.createSyntheticRoot(t);
  const safeFs = fixtureContext.createSafeFilesystem(root);

  fixtureContext.assert.deepEqual(await safeFs.checkCapabilities(), {
    exclusiveRename: "supported",
    atomicSwap: "supported",
    noFollowAny: "unknown",
    resolveBeneath: "unknown",
    rootAnchored: "supported",
  });
});


fixtureContext.test("successful mutation reports applied atomic namespace state and unknown durability", async (t) => {
  const root = await fixtureContext.createSyntheticRoot(t);
  const safeFs = fixtureContext.createSafeFilesystem(root);
  await fixtureContext.fs.writeFile(fixtureContext.path.join(root, "candidate.md"), "candidate bytes");

  const result = await safeFs.publishExclusive("candidate.md", "target.md");
  fixtureContext.assert.deepEqual(result, {
    atomic: true,
    mutationState: fixtureContext.SAFE_FILESYSTEM_MUTATION_STATES.APPLIED,
    durability: fixtureContext.SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
  });
  fixtureContext.assert.equal(Object.hasOwn(result, "parentDirectoriesSynced"), false);
  fixtureContext.assert.equal(await fixtureContext.fs.readFile(fixtureContext.path.join(root, "target.md"), "utf8"), "candidate bytes");
});


fixtureContext.test("confirmed EXCL collision is not_applied and preserves both objects", async (t) => {
  const root = await fixtureContext.createSyntheticRoot(t);
  const safeFs = fixtureContext.createSafeFilesystem(root);
  await fixtureContext.fs.writeFile(fixtureContext.path.join(root, "candidate.md"), "recoverable candidate");
  await fixtureContext.fs.writeFile(fixtureContext.path.join(root, "target.md"), "concurrent target");

  await fixtureContext.captureSafeFilesystemError(
    safeFs.publishExclusive("candidate.md", "target.md"),
    fixtureContext.SAFE_FILESYSTEM_ERROR_CODES.ALREADY_EXISTS,
    { mutationState: "not_applied", durability: "not_attempted" },
  );
  fixtureContext.assert.equal(await fixtureContext.fs.readFile(fixtureContext.path.join(root, "candidate.md"), "utf8"), "recoverable candidate");
  fixtureContext.assert.equal(await fixtureContext.fs.readFile(fixtureContext.path.join(root, "target.md"), "utf8"), "concurrent target");
});


fixtureContext.test("target creation in the pre-syscall window wins without data loss", async (t) => {
  const root = await fixtureContext.createSyntheticRoot(t);
  await fixtureContext.fs.writeFile(fixtureContext.path.join(root, "candidate.md"), "recoverable candidate");

  const response = await fixtureContext.runPausedMutation([
    "publish-exclusive",
    root,
    "candidate.md",
    "target.md",
  ], async () => {
    await fixtureContext.fs.writeFile(fixtureContext.path.join(root, "target.md"), "intervening target");
  });
  const body = fixtureContext.parseNative(response);

  fixtureContext.assert.equal(response.exitCode, 1);
  fixtureContext.assert.equal(body.code, "ALREADY_EXISTS");
  fixtureContext.assert.equal(body.mutationState, "not_applied");
  fixtureContext.assert.equal(body.durability, "not_attempted");
  fixtureContext.assert.equal(await fixtureContext.fs.readFile(fixtureContext.path.join(root, "candidate.md"), "utf8"), "recoverable candidate");
  fixtureContext.assert.equal(await fixtureContext.fs.readFile(fixtureContext.path.join(root, "target.md"), "utf8"), "intervening target");
});


fixtureContext.test("executor rejection proven before helper start is not_applied", async () => {
  const safeFs = fixtureContext.createSafeFilesystem("/synthetic/root", {
    async execute() {
      throw new fixtureContext.SafeFilesystemExecutionError(false);
    },
  });

  await fixtureContext.captureSafeFilesystemError(
    safeFs.publishExclusive("candidate.md", "target.md"),
    fixtureContext.SAFE_FILESYSTEM_ERROR_CODES.OPERATION_FAILED,
    { mutationState: "not_applied", durability: "not_attempted" },
  );
});


fixtureContext.test("executor timeout after helper start is unknown", async () => {
  const safeFs = fixtureContext.createSafeFilesystem("/synthetic/root", {
    async execute() {
      throw new fixtureContext.SafeFilesystemExecutionError(true);
    },
  });

  await fixtureContext.captureSafeFilesystemError(
    safeFs.publishExclusive("candidate.md", "target.md"),
    fixtureContext.SAFE_FILESYSTEM_ERROR_CODES.OPERATION_FAILED,
    { mutationState: "unknown", durability: "unknown" },
  );
});


fixtureContext.test("truncated JSON after mutation is unknown", async (t) => {
  const root = await fixtureContext.createSyntheticRoot(t);
  await fixtureContext.fs.writeFile(fixtureContext.path.join(root, "candidate.md"), "candidate bytes");
  const safeFs = fixtureContext.createSafeFilesystem(root, {
    async execute() {
      await fixtureContext.fs.rename(fixtureContext.path.join(root, "candidate.md"), fixtureContext.path.join(root, "target.md"));
      return { exitCode: 0, stdout: "{\"ok\":true", stderr: "" };
    },
  });

  await fixtureContext.captureSafeFilesystemError(
    safeFs.publishExclusive("candidate.md", "target.md"),
    fixtureContext.SAFE_FILESYSTEM_ERROR_CODES.OPERATION_FAILED,
    { mutationState: "unknown", durability: "unknown" },
  );
});


fixtureContext.test("malformed JSON after mutation is unknown", async (t) => {
  const root = await fixtureContext.createSyntheticRoot(t);
  await fixtureContext.fs.writeFile(fixtureContext.path.join(root, "candidate.md"), "candidate bytes");
  const safeFs = fixtureContext.createSafeFilesystem(root, {
    async execute() {
      await fixtureContext.fs.rename(fixtureContext.path.join(root, "candidate.md"), fixtureContext.path.join(root, "target.md"));
      return { exitCode: 0, stdout: "not-json", stderr: "" };
    },
  });

  await fixtureContext.captureSafeFilesystemError(
    safeFs.publishExclusive("candidate.md", "target.md"),
    fixtureContext.SAFE_FILESYSTEM_ERROR_CODES.OPERATION_FAILED,
    { mutationState: "unknown", durability: "unknown" },
  );
});


fixtureContext.test("EINVAL from the post-mutation directory sync is unsupported but still applied", async (t) => {
  const root = await fixtureContext.createSyntheticRoot(t);
  await fixtureContext.fs.writeFile(fixtureContext.path.join(root, "source.md"), "source moves");
  const response = await fixtureContext.runNative([
    "move-exclusive",
    root,
    "source.md",
    "destination.md",
  ], { env: { DOCNEST_SAFEFS_TEST_FSYNC_ERRNO: "EINVAL" } });
  const body = fixtureContext.parseNative(response);

  fixtureContext.assert.equal(body.code, "UNSUPPORTED_FILESYSTEM");
  fixtureContext.assert.equal(body.mutationState, "applied");
  fixtureContext.assert.equal(body.durability, "failed");
  fixtureContext.assert.equal(await fixtureContext.fs.readFile(fixtureContext.path.join(root, "destination.md"), "utf8"), "source moves");
});


fixtureContext.test("ENOTSUP, EOPNOTSUPP, and EXDEV remain unsupported without fallback", async (t) => {
  const root = await fixtureContext.createSyntheticRoot(t);

  for (const injected of ["ENOTSUP", "EOPNOTSUPP", "EXDEV"]) {
    await fixtureContext.fs.writeFile(fixtureContext.path.join(root, "source.md"), `source:${injected}`);
    const response = await fixtureContext.runNative([
      "move-exclusive",
      root,
      "source.md",
      "destination.md",
    ], { env: { DOCNEST_SAFEFS_TEST_RENAME_ERRNO: injected } });
    const body = fixtureContext.parseNative(response);
    fixtureContext.assert.equal(body.code, "UNSUPPORTED_FILESYSTEM");
    fixtureContext.assert.equal(body.mutationState, "not_applied");
    fixtureContext.assert.equal(body.durability, "not_attempted");
    fixtureContext.assert.equal(await fixtureContext.fs.readFile(fixtureContext.path.join(root, "source.md"), "utf8"), `source:${injected}`);
    await fixtureContext.assert.rejects(fixtureContext.fs.access(fixtureContext.path.join(root, "destination.md")));
  }
});


fixtureContext.test("structurally invalid direct native request is INVALID_ARGUMENT before mutation", async (t) => {
  const root = await fixtureContext.createSyntheticRoot(t);
  await fixtureContext.fs.writeFile(fixtureContext.path.join(root, "source.md"), "inside");
  const response = await fixtureContext.runNative(["move-exclusive", root, "source.md", "a/../b"]);
  const body = fixtureContext.parseNative(response);

  fixtureContext.assert.equal(response.exitCode, 64);
  fixtureContext.assert.equal(body.code, "INVALID_ARGUMENT");
  fixtureContext.assert.equal(body.mutationState, "not_applied");
  fixtureContext.assert.equal(body.durability, "not_attempted");
});


fixtureContext.test("malformed helper requests stay private and structured", async (t) => {
  const root = await fixtureContext.createSyntheticRoot(t);
  const privateBytes = "never emit these private bytes";
  await fixtureContext.fs.writeFile(fixtureContext.path.join(root, "private.md"), privateBytes);

  for (const args of [[], ["unknown", root], ["inspect", root], ["exchange", root, "private.md"]]) {
    const response = await fixtureContext.runNative(args);
    const body = fixtureContext.parseNative(response);
    fixtureContext.assert.equal(response.exitCode, 64);
    fixtureContext.assert.equal(body.code, "INVALID_ARGUMENT");
    fixtureContext.assert.equal(body.mutationState, "not_applied");
    fixtureContext.assert.doesNotMatch(response.stdout + response.stderr, new RegExp(privateBytes));
  }
});


fixtureContext.test("JavaScript adapter uses direct bounded execution with shell disabled", async () => {
  let observed;
  const executor = {
    async execute(request) {
      observed = request;
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          ok: true,
          operation: "capability_check",
          capabilities: {
            exclusiveRename: "supported",
            atomicSwap: "supported",
            noFollowAny: "unknown",
            resolveBeneath: "unknown",
            rootAnchored: "supported",
          },
        }),
        stderr: "",
      };
    },
  };
  const safeFs = fixtureContext.createSafeFilesystem("/synthetic/root", executor);

  await safeFs.checkCapabilities();
  fixtureContext.assert.deepEqual(observed.args, ["capability", "/synthetic/root"]);
  fixtureContext.assert.equal(observed.shell, false);
  fixtureContext.assert.equal(observed.maxOutputBytes, fixtureContext.MAX_SAFE_FILESYSTEM_OUTPUT_BYTES);
  fixtureContext.assert.equal(Object.isFrozen(observed), true);
  fixtureContext.assert.equal(Object.isFrozen(observed.args), true);
});


fixtureContext.test("contradictory mutation state/durability pairs fail closed as unknown", async () => {
  const malformedResponses = [
    fixtureContext.mutationErrorResponse("publish_exclusive", {
      mutationState: "not_applied",
      durability: "failed",
    }),
    fixtureContext.mutationErrorResponse("publish_exclusive", { mutationState: "made_up" }),
    {
      exitCode: 0,
      stdout: JSON.stringify({
        ok: true,
        operation: "publish_exclusive",
        atomic: true,
        mutationState: "not_applied",
        durability: "not_attempted",
      }),
      stderr: "",
    },
  ];

  for (const response of malformedResponses) {
    const safeFs = fixtureContext.createSafeFilesystem("/synthetic/root", {
      async execute() { return response; },
    });
    await fixtureContext.captureSafeFilesystemError(
      safeFs.publishExclusive("candidate.md", "target.md"),
      fixtureContext.SAFE_FILESYSTEM_ERROR_CODES.OPERATION_FAILED,
      { mutationState: "unknown", durability: "unknown" },
    );
  }
});


fixtureContext.test("production native build contains no test-hook activation strings", async () => {
  const binary = await fixtureContext.fs.readFile(fixtureContext.productionHelperExecutable);
  fixtureContext.assert.equal(binary.includes(Buffer.from("DOCNEST_SAFEFS_TEST_")), false);
});


fixtureContext.test("mechanism exposes only empty-directory cleanup and no file deletion primitive", async () => {
  const source = (await Promise.all(fixtureContext.nativeHelperSources(fixtureContext.nativeSourcePath).map(file => fixtureContext.fs.readFile(file, "utf8")))).join("\n");
  fixtureContext.assert.doesNotMatch(source, /\b(?:unlink|remove)\s*\(/);
  fixtureContext.assert.equal(typeof fixtureContext.MacOSSafeFilesystem.prototype.removeEmptyDirectory, "function");
  fixtureContext.assert.equal(typeof fixtureContext.MacOSSafeFilesystem.prototype.delete, "undefined");
  fixtureContext.assert.equal(typeof fixtureContext.MacOSSafeFilesystem.prototype.unlink, "undefined");
  fixtureContext.assert.equal(typeof fixtureContext.MacOSSafeFilesystem.prototype.remove, "undefined");
  fixtureContext.assert.equal(typeof fixtureContext.MacOSSafeFilesystem.prototype.publishExclusive, "function");
  fixtureContext.assert.equal(typeof fixtureContext.MacOSSafeFilesystem.prototype.exchangeEntries, "function");
  fixtureContext.assert.equal(typeof fixtureContext.MacOSSafeFilesystem.prototype.moveExclusive, "function");
});
