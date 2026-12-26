/*
 * Purpose: Checks safe page asset commit.recovery behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const fixtureContext = require('../helpers/safe-page-asset-commit-fixture.cjs');


fixtureContext.test("a staging failure preserves the prior active bundle and manifest", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const first = fixtureContext.makeBundle();
  await fixtureContext.commitBundle(root, first);
  const before = await fixtureContext.readBundleState(root, first);
  const second = fixtureContext.makeBundle({
    title: "Replacement",
    bytes: { "reference-diagram": "replacement asset" },
  });
  const failingFs = {
    ...fixtureContext.fs,
    async open(filePath, ...args) {
      if (String(filePath).includes(".docnest-stage-")) {
        throw Object.assign(new Error("synthetic staging failure"), { code: "EIO" });
      }
      return fixtureContext.fs.open(filePath, ...args);
    },
  };

  await fixtureContext.assert.rejects(
    fixtureContext.commitBundle(
      root,
      second,
      fixtureContext.createLegacyUnsafePageAssetBundleCommitterForTests({ fileSystem: failingFs }),
    ),
    /synthetic staging failure/,
  );
  fixtureContext.assert.deepEqual(await fixtureContext.readBundleState(root, first), before);
});


fixtureContext.test("asset activation failure rolls back without losing the prior bundle", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const first = fixtureContext.makeBundle();
  await fixtureContext.commitBundle(root, first);
  const before = await fixtureContext.readBundleState(root, first);
  const second = fixtureContext.makeBundle({
    title: "Replacement",
    bytes: { "reference-diagram": "replacement asset" },
  });
  const assetTarget = fixtureContext.path.join(await fixtureContext.fs.realpath(root), second.assetPlan.assets[0].targetRelativePath);
  let failed = false;
  const failingFs = {
    ...fixtureContext.fs,
    async rename(source, destination) {
      if (!failed && destination === assetTarget && String(source).includes(".docnest-stage-")) {
        failed = true;
        throw Object.assign(new Error("synthetic asset activation failure"), { code: "EIO" });
      }
      return fixtureContext.fs.rename(source, destination);
    },
  };

  await fixtureContext.assert.rejects(
    fixtureContext.commitBundle(
      root,
      second,
      fixtureContext.createLegacyUnsafePageAssetBundleCommitterForTests({ fileSystem: failingFs }),
    ),
    (error) => error.code === "ACTIVATION_FAILED",
  );
  fixtureContext.assert.deepEqual(await fixtureContext.readBundleState(root, first), before);
});


fixtureContext.test("Markdown activation failure rolls back activated assets", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const first = fixtureContext.makeBundle();
  await fixtureContext.commitBundle(root, first);
  const before = await fixtureContext.readBundleState(root, first);
  const second = fixtureContext.makeBundle({
    title: "Replacement",
    bytes: { "reference-diagram": "replacement asset" },
  });
  const markdownTarget = fixtureContext.path.join(await fixtureContext.fs.realpath(root), second.candidate.targetRelativePath);
  let failed = false;
  const failingFs = {
    ...fixtureContext.fs,
    async rename(source, destination) {
      if (!failed && destination === markdownTarget && String(source).includes(".docnest-stage-")) {
        failed = true;
        throw Object.assign(new Error("synthetic page activation failure"), { code: "EIO" });
      }
      return fixtureContext.fs.rename(source, destination);
    },
  };

  await fixtureContext.assert.rejects(
    fixtureContext.commitBundle(
      root,
      second,
      fixtureContext.createLegacyUnsafePageAssetBundleCommitterForTests({ fileSystem: failingFs }),
    ),
    (error) => error.code === "ACTIVATION_FAILED",
  );
  fixtureContext.assert.deepEqual(await fixtureContext.readBundleState(root, first), before);
});


fixtureContext.test("manifest failure after active-file mutation is recovered forward", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const first = fixtureContext.makeBundle();
  await fixtureContext.commitBundle(root, first);
  const second = fixtureContext.makeBundle({
    title: "Replacement",
    bytes: { "reference-diagram": "replacement asset" },
  });
  await fixtureContext.interruptAtManifest(root, second);

  fixtureContext.assert.equal(fixtureContext.manifestEntry(await fixtureContext.readManifest(root)).generatedHash, first.candidate.generatedHash);
  const recovery = await new fixtureContext.SafePageCommitter().recover(root);
  fixtureContext.assert.equal(recovery.status, "recovered");
  fixtureContext.assert.equal(fixtureContext.manifestEntry(await fixtureContext.readManifest(root)).generatedHash, second.candidate.generatedHash);
});


fixtureContext.test("restart recovers a crash after partial asset activation", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const blocks = [
    fixtureContext.assetBlock("image", "a", "a.png"),
    fixtureContext.assetBlock("image", "b", "b.png"),
  ];
  const first = fixtureContext.makeBundle({ blocks });
  await fixtureContext.commitBundle(root, first);
  const before = await fixtureContext.readBundleState(root, first);
  const second = fixtureContext.makeBundle({
    blocks,
    title: "Replacement",
    bytes: { "reference-a": "new a", "reference-b": "new b" },
  });
  const resolvedRoot = await fixtureContext.fs.realpath(root);
  const secondAssetTarget = fixtureContext.path.join(resolvedRoot, second.assetPlan.assets[1].targetRelativePath);
  let activationFailed = false;
  let rollbackFailed = false;
  const crashingFs = {
    ...fixtureContext.fs,
    async rename(source, destination) {
      if (!activationFailed && destination === secondAssetTarget
        && String(source).includes(".docnest-stage-")) {
        activationFailed = true;
        throw Object.assign(new Error("crash after first asset"), { code: "EIO" });
      }
      if (activationFailed && !rollbackFailed && String(source).includes(".docnest-backup-")) {
        rollbackFailed = true;
        throw Object.assign(new Error("process stopped during rollback"), { code: "EIO" });
      }
      return fixtureContext.fs.rename(source, destination);
    },
  };
  await fixtureContext.assert.rejects(fixtureContext.commitBundle(
    root,
    second,
    fixtureContext.createLegacyUnsafePageAssetBundleCommitterForTests({ fileSystem: crashingFs }),
  ));

  const recovery = await new fixtureContext.SafePageCommitter().recover(root);
  fixtureContext.assert.equal(recovery.status, "rolled_back");
  fixtureContext.assert.deepEqual(await fixtureContext.readBundleState(root, first), before);
});


fixtureContext.test("restart recovers a crash after all assets but before Markdown", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const first = fixtureContext.makeBundle();
  await fixtureContext.commitBundle(root, first);
  const before = await fixtureContext.readBundleState(root, first);
  const second = fixtureContext.makeBundle({
    title: "Replacement",
    bytes: { "reference-diagram": "replacement asset" },
  });
  const markdownTarget = fixtureContext.path.join(await fixtureContext.fs.realpath(root), second.candidate.targetRelativePath);
  let activationFailed = false;
  let rollbackFailed = false;
  const crashingFs = {
    ...fixtureContext.fs,
    async rename(source, destination) {
      if (!activationFailed && destination === markdownTarget
        && String(source).includes(".docnest-stage-")) {
        activationFailed = true;
        throw Object.assign(new Error("crash before Markdown"), { code: "EIO" });
      }
      if (activationFailed && !rollbackFailed && String(source).includes(".docnest-backup-")) {
        rollbackFailed = true;
        throw Object.assign(new Error("process stopped during rollback"), { code: "EIO" });
      }
      return fixtureContext.fs.rename(source, destination);
    },
  };
  await fixtureContext.assert.rejects(fixtureContext.commitBundle(
    root,
    second,
    fixtureContext.createLegacyUnsafePageAssetBundleCommitterForTests({ fileSystem: crashingFs }),
  ));

  const recovery = await new fixtureContext.SafePageCommitter().recover(root);
  fixtureContext.assert.equal(recovery.status, "rolled_back");
  fixtureContext.assert.deepEqual(await fixtureContext.readBundleState(root, first), before);
});


fixtureContext.test("restart finishes a crash after Markdown activation but before manifest", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const bundle = fixtureContext.makeBundle();
  await fixtureContext.interruptAtManifest(root, bundle);

  const recovery = await new fixtureContext.SafePageCommitter().recover(root);
  fixtureContext.assert.equal(recovery.status, "recovered");
  fixtureContext.assert.equal((await fixtureContext.readBundleState(root, bundle)).markdown, bundle.candidate.markdown);
});


fixtureContext.test("interrupted DocNest-created assets are not reported as user conflicts", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const bundle = fixtureContext.makeBundle();
  const markdownTarget = fixtureContext.path.join(await fixtureContext.fs.realpath(root), bundle.candidate.targetRelativePath);
  const assetTarget = fixtureContext.path.join(await fixtureContext.fs.realpath(root), bundle.assetPlan.assets[0].targetRelativePath);
  let activationFailed = false;
  let rollbackFailed = false;
  const crashingFs = {
    ...fixtureContext.fs,
    async rename(source, destination) {
      if (!activationFailed && destination === markdownTarget
        && String(source).includes(".docnest-stage-")) {
        activationFailed = true;
        throw Object.assign(new Error("crash before Markdown"), { code: "EIO" });
      }
      return fixtureContext.fs.rename(source, destination);
    },
    async rm(target, options) {
      if (activationFailed && !rollbackFailed && target === assetTarget) {
        rollbackFailed = true;
        throw Object.assign(new Error("process stopped before cleanup"), { code: "EIO" });
      }
      return fixtureContext.fs.rm(target, options);
    },
  };
  await fixtureContext.assert.rejects(fixtureContext.commitBundle(
    root,
    bundle,
    fixtureContext.createLegacyUnsafePageAssetBundleCommitterForTests({ fileSystem: crashingFs }),
  ));

  const recovery = await new fixtureContext.SafePageCommitter().recover(root);
  fixtureContext.assert.equal(recovery.status, "rolled_back");
  await fixtureContext.assert.rejects(fixtureContext.fs.access(assetTarget));
});


fixtureContext.test("restart rolls back an interruption after intent but before activation", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const first = fixtureContext.makeBundle();
  await fixtureContext.commitBundle(root, first);
  const before = await fixtureContext.readBundleState(root, first);
  const second = fixtureContext.makeBundle({
    title: "Replacement",
    bytes: { "reference-diagram": "replacement asset" },
  });
  const resolvedRoot = await fixtureContext.fs.realpath(root);
  const intentPath = fixtureContext.path.join(resolvedRoot, ".docnest", "page-commit-intent.json");
  const pagePath = fixtureContext.path.join(resolvedRoot, second.candidate.targetRelativePath);
  let intentActive = false;
  let interrupted = false;
  const crashingFs = {
    ...fixtureContext.fs,
    async rename(source, destination) {
      const result = await fixtureContext.fs.rename(source, destination);
      if (destination === intentPath) intentActive = true;
      return result;
    },
    async lstat(target) {
      if (intentActive && !interrupted && target === pagePath) {
        interrupted = true;
        throw Object.assign(new Error("process stopped before activation"), { code: "EIO" });
      }
      return fixtureContext.fs.lstat(target);
    },
  };
  await fixtureContext.assert.rejects(fixtureContext.commitBundle(
    root,
    second,
    fixtureContext.createLegacyUnsafePageAssetBundleCommitterForTests({ fileSystem: crashingFs }),
  ));

  const recovery = await new fixtureContext.SafePageCommitter().recover(root);
  fixtureContext.assert.equal(recovery.status, "rolled_back");
  fixtureContext.assert.deepEqual(await fixtureContext.readBundleState(root, first), before);
});


fixtureContext.test("restart finishes cleanup after manifest advancement", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const first = fixtureContext.makeBundle();
  await fixtureContext.commitBundle(root, first);
  const second = fixtureContext.makeBundle({
    title: "Replacement",
    bytes: { "reference-diagram": "replacement asset" },
  });
  let cleanupFailed = false;
  const cleanupFailingFs = {
    ...fixtureContext.fs,
    async rm(target, options) {
      if (!cleanupFailed && String(target).includes(".docnest-backup-")) {
        cleanupFailed = true;
        throw Object.assign(new Error("cleanup interrupted"), { code: "EIO" });
      }
      return fixtureContext.fs.rm(target, options);
    },
  };

  const result = await fixtureContext.commitBundle(
    root,
    second,
    fixtureContext.createLegacyUnsafePageAssetBundleCommitterForTests({ fileSystem: cleanupFailingFs }),
  );
  fixtureContext.assert.equal(result.status, "committed");
  fixtureContext.assert.equal(result.recoveryPending, true);
  fixtureContext.assert.equal(fixtureContext.manifestEntry(await fixtureContext.readManifest(root)).generatedHash, second.candidate.generatedHash);

  fixtureContext.assert.equal((await new fixtureContext.SafePageCommitter().recover(root)).status, "recovered");
  fixtureContext.assert.equal((await new fixtureContext.SafePageCommitter().recover(root)).status, "none");
});


fixtureContext.test("recovery is idempotent after completing an interrupted commit", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const bundle = fixtureContext.makeBundle();
  await fixtureContext.interruptAtManifest(root, bundle);

  fixtureContext.assert.equal((await new fixtureContext.SafePageCommitter().recover(root)).status, "recovered");
  fixtureContext.assert.equal((await new fixtureContext.SafePageCommitter().recover(root)).status, "none");
});
