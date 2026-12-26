/*
 * Purpose: Checks safe page asset commit behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const fixtureContext = require('../helpers/safe-page-asset-commit-fixture.cjs');


fixtureContext.test("first page and asset commit succeeds", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const bundle = fixtureContext.makeBundle();
  const result = await fixtureContext.commitBundle(root, bundle);
  const state = await fixtureContext.readBundleState(root, bundle);
  const entry = fixtureContext.manifestEntry(state.manifest);

  fixtureContext.assert.equal(result.status, "committed");
  fixtureContext.assert.equal(state.markdown, bundle.candidate.markdown);
  fixtureContext.assert.deepEqual(state.assets["reference-diagram"], Buffer.from("bytes:reference-diagram"));
  fixtureContext.assert.equal(entry.assets[0].required, true);
});


fixtureContext.test("page and multiple assets commit succeeds", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const bundle = fixtureContext.makeBundle({
    blocks: [
      fixtureContext.assetBlock("image", "diagram", "diagram.png"),
      fixtureContext.assetBlock("file", "spec", "specification.pdf"),
    ],
  });

  const result = await fixtureContext.commitBundle(root, bundle);
  const entry = fixtureContext.manifestEntry(await fixtureContext.readManifest(root));
  fixtureContext.assert.equal(result.status, "committed");
  fixtureContext.assert.equal(entry.assets.filter((asset) => asset.required).length, 2);
  for (const asset of bundle.assetPlan.assets) await fixtureContext.fs.access(fixtureContext.path.join(root, asset.targetRelativePath));
});


fixtureContext.test("an unchanged committed asset is reused without rewriting", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const first = fixtureContext.makeBundle();
  await fixtureContext.commitBundle(root, first);
  const second = fixtureContext.makeBundle({ title: "Architecture v2", includeReferences: [] });
  const assetTarget = fixtureContext.path.join(await fixtureContext.fs.realpath(root), first.assetPlan.assets[0].targetRelativePath);
  let assetActivations = 0;
  const recordingFs = {
    ...fixtureContext.fs,
    async rename(source, destination) {
      if (destination === assetTarget) assetActivations += 1;
      return fixtureContext.fs.rename(source, destination);
    },
  };

  await fixtureContext.commitBundle(
    root,
    second,
    fixtureContext.createLegacyUnsafePageAssetBundleCommitterForTests({ fileSystem: recordingFs }),
  );
  fixtureContext.assert.equal(assetActivations, 0);
  fixtureContext.assert.deepEqual(await fixtureContext.fs.readFile(assetTarget), Buffer.from("bytes:reference-diagram"));
});


fixtureContext.test("required new assets are active before new Markdown", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const bundle = fixtureContext.makeBundle();
  const resolvedRoot = await fixtureContext.fs.realpath(root);
  const markdownTarget = fixtureContext.path.join(resolvedRoot, bundle.candidate.targetRelativePath);
  const assetTarget = fixtureContext.path.join(resolvedRoot, bundle.assetPlan.assets[0].targetRelativePath);
  let assetPresentAtMarkdownActivation = false;
  const observingFs = {
    ...fixtureContext.fs,
    async rename(source, destination) {
      if (destination === markdownTarget) {
        assetPresentAtMarkdownActivation = (await fixtureContext.fs.readFile(assetTarget, "utf8"))
          === "bytes:reference-diagram";
      }
      return fixtureContext.fs.rename(source, destination);
    },
  };

  await fixtureContext.commitBundle(
    root,
    bundle,
    fixtureContext.createLegacyUnsafePageAssetBundleCommitterForTests({ fileSystem: observingFs }),
  );
  fixtureContext.assert.equal(assetPresentAtMarkdownActivation, true);
});


fixtureContext.test("a local managed-asset edit blocks replacement", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const first = fixtureContext.makeBundle();
  await fixtureContext.commitBundle(root, first);
  const assetPath = fixtureContext.path.join(root, first.assetPlan.assets[0].targetRelativePath);
  await fixtureContext.fs.writeFile(assetPath, "local asset edit");
  const second = fixtureContext.makeBundle({
    title: "Replacement",
    bytes: { "reference-diagram": "replacement asset" },
  });

  const result = await fixtureContext.commitBundle(root, second);
  fixtureContext.assert.equal(result.status, "conflict");
  fixtureContext.assert.equal(result.fileKind, "asset");
  fixtureContext.assert.equal(await fixtureContext.fs.readFile(assetPath, "utf8"), "local asset edit");
  fixtureContext.assert.equal(fixtureContext.manifestEntry(await fixtureContext.readManifest(root)).generatedHash, first.candidate.generatedHash);
});


fixtureContext.test("an unmanaged asset target collision blocks first commit", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const bundle = fixtureContext.makeBundle();
  const assetPath = fixtureContext.path.join(root, bundle.assetPlan.assets[0].targetRelativePath);
  await fixtureContext.fs.mkdir(fixtureContext.path.dirname(assetPath), { recursive: true });
  await fixtureContext.fs.writeFile(assetPath, "unmanaged");

  const result = await fixtureContext.commitBundle(root, bundle);
  fixtureContext.assert.equal(result.status, "conflict");
  fixtureContext.assert.equal(result.reason, "unmanaged_target_collision");
  fixtureContext.assert.equal(await fixtureContext.fs.readFile(assetPath, "utf8"), "unmanaged");
  await fixtureContext.assert.rejects(fixtureContext.fs.access(fixtureContext.path.join(root, bundle.candidate.targetRelativePath)));
});


fixtureContext.test("missing or plan-mismatched asset candidates are rejected before activation", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const bundle = fixtureContext.makeBundle();
  await fixtureContext.assert.rejects(
    fixtureContext.commitBundle(root, { ...bundle, assetCandidates: [] }),
    (error) => error.code === "MISSING_ASSET_CANDIDATE",
  );
  const source = bundle.assetCandidates[0];
  const mismatched = fixtureContext.createAssetCandidate({
    referenceId: source.referenceId,
    sourceBlockId: source.sourceBlockId,
    targetRelativePath: "Architecture/assets/different.png",
    bytes: source.bytes,
  });
  await fixtureContext.assert.rejects(
    fixtureContext.commitBundle(root, { ...bundle, assetCandidates: [mismatched] }),
    (error) => error.code === "INVALID_ASSET_CANDIDATE",
  );
  await fixtureContext.assert.rejects(fixtureContext.fs.access(fixtureContext.path.join(root, bundle.candidate.targetRelativePath)));
});


fixtureContext.test("a managed-asset edit introduced after staging blocks activation", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const first = fixtureContext.makeBundle();
  await fixtureContext.commitBundle(root, first);
  const second = fixtureContext.makeBundle({
    title: "Replacement",
    bytes: { "reference-diagram": "replacement asset" },
  });
  const resolvedRoot = await fixtureContext.fs.realpath(root);
  const intentPath = fixtureContext.path.join(resolvedRoot, ".docnest", "page-commit-intent.json");
  const assetPath = fixtureContext.path.join(resolvedRoot, second.assetPlan.assets[0].targetRelativePath);
  let edited = false;
  const editingFs = {
    ...fixtureContext.fs,
    async rename(source, destination) {
      const result = await fixtureContext.fs.rename(source, destination);
      if (!edited && destination === intentPath) {
        edited = true;
        await fixtureContext.fs.writeFile(assetPath, "late local asset edit");
      }
      return result;
    },
  };

  const result = await fixtureContext.commitBundle(
    root,
    second,
    fixtureContext.createLegacyUnsafePageAssetBundleCommitterForTests({ fileSystem: editingFs }),
  );
  fixtureContext.assert.equal(result.status, "conflict");
  fixtureContext.assert.equal(await fixtureContext.fs.readFile(assetPath, "utf8"), "late local asset edit");
  fixtureContext.assert.equal(fixtureContext.manifestEntry(await fixtureContext.readManifest(root)).generatedHash, first.candidate.generatedHash);
});


fixtureContext.test("the committed source map matches the exact active Markdown", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const bundle = fixtureContext.makeBundle();
  await fixtureContext.commitBundle(root, bundle);
  const markdown = await fixtureContext.fs.readFile(fixtureContext.path.join(root, bundle.candidate.targetRelativePath), "utf8");
  const entry = fixtureContext.manifestEntry(await fixtureContext.readManifest(root));

  fixtureContext.assert.equal(fixtureContext.sha256(markdown), entry.generatedHash);
  fixtureContext.assert.equal(entry.sourceMap.markdownHash, entry.generatedHash);
  fixtureContext.assert.deepEqual(entry.sourceMap, bundle.candidate.sourceMap);
});


fixtureContext.test("committed asset hashes match active bytes", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const bundle = fixtureContext.makeBundle();
  await fixtureContext.commitBundle(root, bundle);
  const entry = fixtureContext.manifestEntry(await fixtureContext.readManifest(root));

  for (const asset of entry.assets.filter((item) => item.required)) {
    fixtureContext.assert.equal(fixtureContext.sha256(await fixtureContext.fs.readFile(fixtureContext.path.join(root, asset.targetRelativePath))), asset.contentHash);
  }
});


fixtureContext.test("stale previously managed assets remain present and owned", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const first = fixtureContext.makeBundle();
  await fixtureContext.commitBundle(root, first);
  const oldAssetPath = fixtureContext.path.join(root, first.assetPlan.assets[0].targetRelativePath);
  const second = fixtureContext.makeBundle({ title: "No assets", blocks: [], includeReferences: [] });

  await fixtureContext.commitBundle(root, second);
  fixtureContext.assert.deepEqual(await fixtureContext.fs.readFile(oldAssetPath), Buffer.from("bytes:reference-diagram"));
  const stale = fixtureContext.manifestEntry(await fixtureContext.readManifest(root)).assets[0];
  fixtureContext.assert.equal(stale.required, false);
  fixtureContext.assert.equal(stale.targetRelativePath, first.assetPlan.assets[0].targetRelativePath);
});


fixtureContext.test("a repeated identical commit is deterministic and safe", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const first = fixtureContext.makeBundle();
  await fixtureContext.commitBundle(root, first);
  const before = await fixtureContext.readBundleState(root, first);
  const repeated = fixtureContext.makeBundle({ includeReferences: [] });

  const result = await fixtureContext.commitBundle(root, repeated);
  fixtureContext.assert.equal(result.status, "unchanged");
  fixtureContext.assert.deepEqual(await fixtureContext.readBundleState(root, repeated), before);
});
