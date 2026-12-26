/*
 * Purpose: Checks native safe filesystem.publication behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const fixtureContext = require('../helpers/native-safe-filesystem-fixture.cjs');


fixtureContext.test("atomic exchange preserves both byte sequences and reports durability conservatively", async (t) => {
  const root = await fixtureContext.createSyntheticRoot(t);
  const safeFs = fixtureContext.createSafeFilesystem(root);
  await fixtureContext.fs.writeFile(fixtureContext.path.join(root, "a.md"), "bytes A");
  await fixtureContext.fs.writeFile(fixtureContext.path.join(root, "b.md"), "bytes B");

  fixtureContext.assert.deepEqual(await safeFs.exchangeEntries("a.md", "b.md"), {
    atomic: true,
    mutationState: "applied",
    durability: "unknown",
  });
  fixtureContext.assert.equal(await fixtureContext.fs.readFile(fixtureContext.path.join(root, "a.md"), "utf8"), "bytes B");
  fixtureContext.assert.equal(await fixtureContext.fs.readFile(fixtureContext.path.join(root, "b.md"), "utf8"), "bytes A");
});


fixtureContext.test("exchange remains one RENAME_SWAP syscall with no ordinary rename fallback", async () => {
  const source = (await Promise.all(fixtureContext.nativeHelperSources(fixtureContext.nativeSourcePath).map(file => fixtureContext.fs.readFile(file, "utf8")))).join("\n");
  const syscallSites = source.match(/result = renameatx_np\(/g) || [];
  fixtureContext.assert.equal(syscallSites.length, 1);
  fixtureContext.assert.match(source, /RENAME_SWAP/);
  fixtureContext.assert.doesNotMatch(source, /\b(?:rename|renameat)\s*\(/);
  fixtureContext.assert.doesNotMatch(source, /\bcopyfile\s*\(/);
});


fixtureContext.test("exclusive move succeeds and reports the namespace result", async (t) => {
  const root = await fixtureContext.createSyntheticRoot(t);
  const safeFs = fixtureContext.createSafeFilesystem(root);
  await fixtureContext.fs.writeFile(fixtureContext.path.join(root, "source.md"), "move bytes");

  const result = await safeFs.moveExclusive("source.md", "destination.md");
  fixtureContext.assert.equal(result.mutationState, "applied");
  fixtureContext.assert.equal(result.durability, "unknown");
  fixtureContext.assert.equal(await fixtureContext.fs.readFile(fixtureContext.path.join(root, "destination.md"), "utf8"), "move bytes");
  await fixtureContext.assert.rejects(fixtureContext.fs.access(fixtureContext.path.join(root, "source.md")));
});


fixtureContext.test("EINVAL from validated advanced rename flags is unsupported, not invalid input", async (t) => {
  const root = await fixtureContext.createSyntheticRoot(t);
  await fixtureContext.fs.writeFile(fixtureContext.path.join(root, "source.md"), "source remains");
  const response = await fixtureContext.runNative([
    "move-exclusive",
    root,
    "source.md",
    "destination.md",
  ], { env: { DOCNEST_SAFEFS_TEST_RENAME_ERRNO: "EINVAL" } });
  const body = fixtureContext.parseNative(response);

  fixtureContext.assert.equal(body.code, "UNSUPPORTED_FILESYSTEM");
  fixtureContext.assert.equal(body.mutationState, "not_applied");
  fixtureContext.assert.equal(await fixtureContext.fs.readFile(fixtureContext.path.join(root, "source.md"), "utf8"), "source remains");
});
