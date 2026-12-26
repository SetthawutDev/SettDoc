/*
 * Purpose: Checks safe page asset commit.core behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const fixtureContext = require('../helpers/safe-page-asset-commit-fixture.cjs');


fixtureContext.test("a local Markdown edit blocks the whole bundle", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const first = fixtureContext.makeBundle();
  await fixtureContext.commitBundle(root, first);
  await fixtureContext.fs.writeFile(fixtureContext.path.join(root, first.candidate.targetRelativePath), "# Local edit\n");
  const second = fixtureContext.makeBundle({
    title: "Replacement",
    bytes: { "reference-diagram": "replacement asset" },
  });

  const result = await fixtureContext.commitBundle(root, second);
  fixtureContext.assert.equal(result.status, "conflict");
  fixtureContext.assert.equal(result.fileKind, "page");
  fixtureContext.assert.deepEqual(
    await fixtureContext.fs.readFile(fixtureContext.path.join(root, first.assetPlan.assets[0].targetRelativePath)),
    Buffer.from("bytes:reference-diagram"),
  );
});


fixtureContext.test("manifest activation occurs only after the complete bundle is active", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const bundle = fixtureContext.makeBundle();
  const resolvedRoot = await fixtureContext.fs.realpath(root);
  const manifestPath = fixtureContext.path.join(resolvedRoot, ".docnest", "manifest.json");
  const pagePath = fixtureContext.path.join(resolvedRoot, bundle.candidate.targetRelativePath);
  const assetPath = fixtureContext.path.join(resolvedRoot, bundle.assetPlan.assets[0].targetRelativePath);
  let completeAtManifest = false;
  const observingFs = {
    ...fixtureContext.fs,
    async rename(source, destination) {
      if (destination === manifestPath) {
        completeAtManifest = fixtureContext.sha256(await fixtureContext.fs.readFile(pagePath)) === bundle.candidate.generatedHash
          && fixtureContext.sha256(await fixtureContext.fs.readFile(assetPath)) === bundle.assetCandidates[0].contentHash;
      }
      return fixtureContext.fs.rename(source, destination);
    },
  };

  await fixtureContext.commitBundle(
    root,
    bundle,
    fixtureContext.createLegacyUnsafePageAssetBundleCommitterForTests({ fileSystem: observingFs }),
  );
  fixtureContext.assert.equal(completeAtManifest, true);
});


fixtureContext.test("unmanaged neighboring files remain untouched", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const neighbor = fixtureContext.path.join(root, "Architecture", "notes.txt");
  await fixtureContext.fs.mkdir(fixtureContext.path.dirname(neighbor), { recursive: true });
  await fixtureContext.fs.writeFile(neighbor, "keep me");

  await fixtureContext.commitBundle(root, fixtureContext.makeBundle());
  fixtureContext.assert.equal(await fixtureContext.fs.readFile(neighbor, "utf8"), "keep me");
});
