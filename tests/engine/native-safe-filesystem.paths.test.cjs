/*
 * Purpose: Checks native safe filesystem.paths behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const fixtureContext = require('../helpers/native-safe-filesystem-fixture.cjs');


fixtureContext.test("inspection returns transaction-only structural evidence", async (t) => {
  const root = await fixtureContext.createSyntheticRoot(t);
  await fixtureContext.fs.writeFile(fixtureContext.path.join(root, "entry.md"), "private bytes");
  const safeFs = fixtureContext.createSafeFilesystem(root);

  const present = await safeFs.inspectEntry("entry.md");
  fixtureContext.assert.equal(present.exists, true);
  fixtureContext.assert.equal(present.type, "file");
  fixtureContext.assert.match(present.device, /^\d+$/);
  fixtureContext.assert.match(present.inode, /^\d+$/);
  fixtureContext.assert.equal(present.size, String(Buffer.byteLength("private bytes")));
  fixtureContext.assert.equal(present.evidenceScope, "live_transaction");
  fixtureContext.assert.deepEqual(await safeFs.inspectEntry("absent.md"), {
    exists: false,
    type: null,
    device: null,
    inode: null,
    size: null,
    evidenceScope: "live_transaction",
  });
  fixtureContext.assert.equal(Object.hasOwn(present, "contents"), false);
});


fixtureContext.test("non-symlink parent substitution cannot create false directory-sync evidence", async (t) => {
  const root = await fixtureContext.createSyntheticRoot(t);
  const managed = fixtureContext.path.join(root, "managed");
  const detached = fixtureContext.path.join(root, "managed-before");
  await fixtureContext.fs.mkdir(managed);
  await fixtureContext.fs.writeFile(fixtureContext.path.join(managed, "candidate.md"), "old candidate remains");

  const response = await fixtureContext.runPausedMutation([
    "publish-exclusive",
    root,
    "managed/candidate.md",
    "managed/target.md",
  ], async () => {
    await fixtureContext.fs.rename(managed, detached);
    await fixtureContext.fs.mkdir(managed);
    await fixtureContext.fs.writeFile(fixtureContext.path.join(managed, "candidate.md"), "new candidate");
  });
  const body = fixtureContext.parseNative(response);

  fixtureContext.assert.equal(response.exitCode, 0);
  fixtureContext.assert.equal(body.mutationState, "applied");
  fixtureContext.assert.equal(body.durability, "unknown");
  fixtureContext.assert.equal(Object.hasOwn(body, "parentDirectoriesSynced"), false);
  fixtureContext.assert.equal(await fixtureContext.fs.readFile(fixtureContext.path.join(managed, "target.md"), "utf8"), "new candidate");
  fixtureContext.assert.equal(await fixtureContext.fs.readFile(fixtureContext.path.join(detached, "candidate.md"), "utf8"), "old candidate remains");
});


fixtureContext.test("source replacement after inspection reports applied identity change", async (t) => {
  const root = await fixtureContext.createSyntheticRoot(t);
  await fixtureContext.fs.writeFile(fixtureContext.path.join(root, "source.md"), "original source");

  const response = await fixtureContext.runPausedMutation([
    "publish-exclusive",
    root,
    "source.md",
    "destination.md",
  ], async () => {
    await fixtureContext.fs.rename(fixtureContext.path.join(root, "source.md"), fixtureContext.path.join(root, "original.md"));
    await fixtureContext.fs.writeFile(fixtureContext.path.join(root, "source.md"), "replacement source");
  }, "after_inspection");
  const body = fixtureContext.parseNative(response);

  fixtureContext.assert.equal(response.exitCode, 1);
  fixtureContext.assert.equal(body.code, "IDENTITY_CHANGED");
  fixtureContext.assert.equal(body.mutationState, "applied");
  fixtureContext.assert.equal(body.durability, "unknown");
  fixtureContext.assert.equal(await fixtureContext.fs.readFile(fixtureContext.path.join(root, "original.md"), "utf8"), "original source");
  fixtureContext.assert.equal(await fixtureContext.fs.readFile(fixtureContext.path.join(root, "destination.md"), "utf8"), "replacement source");
});


fixtureContext.test("EINVAL from O_RESOLVE_BENEATH path open is unsupported", async (t) => {
  const root = await fixtureContext.createSyntheticRoot(t);
  await fixtureContext.fs.writeFile(fixtureContext.path.join(root, "source.md"), "source remains");
  const response = await fixtureContext.runNative([
    "move-exclusive",
    root,
    "source.md",
    "destination.md",
  ], { env: { DOCNEST_SAFEFS_TEST_OPENAT_ERRNO: "EINVAL" } });
  const body = fixtureContext.parseNative(response);

  fixtureContext.assert.equal(body.code, "UNSUPPORTED_FILESYSTEM");
  fixtureContext.assert.equal(body.mutationState, "not_applied");
});


fixtureContext.test("canonical POSIX relative paths, NFC Unicode, colons, and .docnest are accepted", async (t) => {
  const root = await fixtureContext.createSyntheticRoot(t);
  await fixtureContext.fs.mkdir(fixtureContext.path.join(root, "nested"));
  await fixtureContext.fs.mkdir(fixtureContext.path.join(root, ".docnest"));
  await fixtureContext.fs.writeFile(fixtureContext.path.join(root, "normal.md"), "normal");
  await fixtureContext.fs.writeFile(fixtureContext.path.join(root, "nested", "page.md"), "nested");
  await fixtureContext.fs.writeFile(fixtureContext.path.join(root, "é.md"), "unicode");
  await fixtureContext.fs.writeFile(fixtureContext.path.join(root, "report:2026.md"), "colon");
  await fixtureContext.fs.writeFile(fixtureContext.path.join(root, ".docnest", "manifest.json"), "{}");
  const safeFs = fixtureContext.createSafeFilesystem(root);

  for (const accepted of [
    "normal.md",
    "nested/page.md",
    "é.md",
    "report:2026.md",
    ".docnest/manifest.json",
  ]) {
    fixtureContext.assert.equal((await safeFs.inspectEntry(accepted)).exists, true);
  }
});


fixtureContext.test("noncanonical relative paths are rejected before native execution", async () => {
  let executions = 0;
  const safeFs = fixtureContext.createSafeFilesystem("/synthetic/root", {
    async execute() {
      executions += 1;
      throw new Error("must not execute");
    },
  });
  const overPathMax = "a".repeat(fixtureContext.NATIVE_PATH_MAX_BYTES);
  const rejected = [
    "",
    "a\\b",
    "a//b",
    "a/./b",
    "a/../b",
    "../b",
    "/absolute.md",
    "trailing/",
    "C:/absolute.md",
    "\\\\server\\share",
    "file://absolute/path",
    "file:/absolute/path",
    "control\u0001.md",
    "e\u0301.md",
    overPathMax,
    "\ud800.md",
  ];

  for (const candidate of rejected) {
    await fixtureContext.captureSafeFilesystemError(
      safeFs.inspectEntry(candidate),
      fixtureContext.SAFE_FILESYSTEM_ERROR_CODES.INVALID_ARGUMENT,
      { mutationState: "not_applied", durability: "not_attempted" },
    );
  }
  fixtureContext.assert.equal(executions, 0);
});


fixtureContext.test("native structural path checks independently reject escape syntax", async (t) => {
  const root = await fixtureContext.createSyntheticRoot(t);
  await fixtureContext.fs.writeFile(fixtureContext.path.join(root, "source.md"), "inside");
  for (const unsafe of [
    "../outside.md",
    "/absolute.md",
    "a/./b",
    "a//b",
    "a/../b",
    "trailing/",
    "a\\b",
    "C:/absolute.md",
    "file://absolute/path",
    "file:/absolute/path",
  ]) {
    const response = await fixtureContext.runNative(["move-exclusive", root, "source.md", unsafe]);
    fixtureContext.assert.equal(response.exitCode, 64);
    fixtureContext.assert.equal(fixtureContext.parseNative(response).code, "INVALID_ARGUMENT");
  }
  fixtureContext.assert.equal(await fixtureContext.fs.readFile(fixtureContext.path.join(root, "source.md"), "utf8"), "inside");
});


fixtureContext.test("symlink leaf misuse is rejected without touching its outside target", async (t) => {
  const root = await fixtureContext.createSyntheticRoot(t);
  const outsideRoot = await fixtureContext.createSyntheticRoot(t, "docnest-native-safe-fs-outside-");
  const sentinel = fixtureContext.path.join(outsideRoot, "sentinel.md");
  await fixtureContext.fs.writeFile(sentinel, "outside sentinel");
  await fixtureContext.fs.symlink(sentinel, fixtureContext.path.join(root, "candidate-link"));

  const response = await fixtureContext.runNative(["publish-exclusive", root, "candidate-link", "target.md"]);
  const body = fixtureContext.parseNative(response);
  fixtureContext.assert.notEqual(response.exitCode, 0);
  fixtureContext.assert.equal(body.code, "PATH_UNSAFE");
  fixtureContext.assert.equal(body.mutationState, "not_applied");
  fixtureContext.assert.equal(await fixtureContext.fs.readFile(sentinel, "utf8"), "outside sentinel");
  await fixtureContext.assert.rejects(fixtureContext.fs.access(fixtureContext.path.join(root, "target.md")));
});


fixtureContext.test("directory component changed to a symlink cannot escape the root", async (t) => {
  const root = await fixtureContext.createSyntheticRoot(t);
  const outsideRoot = await fixtureContext.createSyntheticRoot(t, "docnest-native-safe-fs-outside-");
  const managed = fixtureContext.path.join(root, "managed");
  const detached = fixtureContext.path.join(root, "managed-original");
  const sentinel = fixtureContext.path.join(outsideRoot, "target.md");
  await fixtureContext.fs.mkdir(managed);
  await fixtureContext.fs.writeFile(fixtureContext.path.join(managed, "candidate.md"), "candidate remains");
  await fixtureContext.fs.writeFile(sentinel, "outside sentinel");

  const response = await fixtureContext.runPausedMutation([
    "publish-exclusive",
    root,
    "managed/candidate.md",
    "managed/target.md",
  ], async () => {
    await fixtureContext.fs.rename(managed, detached);
    await fixtureContext.fs.symlink(outsideRoot, managed);
  });

  fixtureContext.assert.equal(response.exitCode, 1);
  fixtureContext.assert.equal(fixtureContext.parseNative(response).code, "PATH_UNSAFE");
  fixtureContext.assert.equal(await fixtureContext.fs.readFile(sentinel, "utf8"), "outside sentinel");
  fixtureContext.assert.equal(await fixtureContext.fs.readFile(fixtureContext.path.join(detached, "candidate.md"), "utf8"), "candidate remains");
});



fixtureContext.test("empty-directory cleanup rejects files, non-empty directories, symlinks and root paths", async (t) => {
  const root = await fixtureContext.createSyntheticRoot(t);
  const outside = await fixtureContext.createSyntheticRoot(t);
  const safeFilesystem = fixtureContext.createSafeFilesystem(root);
  await fixtureContext.fs.writeFile(fixtureContext.path.join(root, "file.md"), "local content");
  await fixtureContext.fs.mkdir(fixtureContext.path.join(root, "nonempty"));
  await fixtureContext.fs.writeFile(fixtureContext.path.join(root, "nonempty/user.txt"), "user content");
  await fixtureContext.fs.mkdir(fixtureContext.path.join(root, "empty"));
  await fixtureContext.fs.mkdir(fixtureContext.path.join(outside, "child"));
  await fixtureContext.fs.symlink(outside, fixtureContext.path.join(root, "escape"));
  await fixtureContext.assert.rejects(safeFilesystem.removeEmptyDirectory("file.md"), { code: "PATH_UNSAFE" });
  await fixtureContext.assert.rejects(safeFilesystem.removeEmptyDirectory("nonempty"), { code: "DIRECTORY_NOT_EMPTY" });
  await fixtureContext.assert.rejects(safeFilesystem.removeEmptyDirectory("escape/child"), { code: "PATH_UNSAFE" });
  for (const invalid of [".", "..", "", "/", "../other"]) await fixtureContext.assert.rejects(safeFilesystem.removeEmptyDirectory(invalid), { code: "INVALID_ARGUMENT" });
  fixtureContext.assert.equal((await safeFilesystem.removeEmptyDirectory("empty")).mutationState, "applied");
  await fixtureContext.assert.rejects(fixtureContext.fs.stat(fixtureContext.path.join(root, "empty")), { code: "ENOENT" });
  fixtureContext.assert.equal(await fixtureContext.fs.readFile(fixtureContext.path.join(root, "file.md"), "utf8"), "local content");
  fixtureContext.assert.equal(await fixtureContext.fs.readFile(fixtureContext.path.join(root, "nonempty/user.txt"), "utf8"), "user content");
  fixtureContext.assert.equal((await fixtureContext.fs.stat(fixtureContext.path.join(outside, "child"))).isDirectory(), true);
  fixtureContext.assert.equal((await fixtureContext.fs.stat(root)).isDirectory(), true);
});
