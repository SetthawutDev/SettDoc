/*
 * Purpose: Checks safe transaction metadata.scheduling behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const fixtureContext = require('../helpers/safe-transaction-metadata-fixture.cjs');


fixtureContext.test("UNKNOWN with candidate provably active reconciles forward without retry", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const native = fixtureContext.nativeSafeFilesystem(root);
  let manifestCalls = 0;
  const store = new fixtureContext.SafeTransactionMetadataStore({
    safeFilesystemFactory: async () => fixtureContext.wrappedSafeFilesystem(native, {
      async publishExclusive(source, destination) {
        if (destination !== fixtureContext.MANIFEST_RELATIVE_PATH) {
          return native.publishExclusive(source, destination);
        }
        manifestCalls += 1;
        await native.publishExclusive(source, destination);
        throw fixtureContext.unknownError();
      },
    }),
    randomId: (() => { let id = 0; return () => `stage-${++id}`; })(),
  });

  const result = await store.publishManifest({
    storageRoot: root,
    transactionId: "tx-unknown-applied",
    projectId: "project-1",
    manifest: fixtureContext.manifest("unknown-applied"),
  });

  fixtureContext.assert.equal(result.status, "applied");
  fixtureContext.assert.equal(result.reconciled, true);
  fixtureContext.assert.equal(manifestCalls, 1);
  fixtureContext.assert.deepEqual(await fixtureContext.readManifest(root), fixtureContext.manifest("unknown-applied"));
});


fixtureContext.test("UNKNOWN with prior still active reconciles not_applied without retry", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const prior = fixtureContext.manifest("unknown-prior");
  await fixtureContext.seedManifest(root, prior);
  const native = fixtureContext.nativeSafeFilesystem(root);
  let exchangeCalls = 0;
  const store = new fixtureContext.SafeTransactionMetadataStore({
    safeFilesystemFactory: async () => fixtureContext.wrappedSafeFilesystem(native, {
      async exchangeEntries() {
        exchangeCalls += 1;
        throw fixtureContext.unknownError();
      },
    }),
    randomId: (() => { let id = 0; return () => `stage-${++id}`; })(),
  });

  const result = await store.publishManifest({
    storageRoot: root,
    transactionId: "tx-unknown-not-applied",
    projectId: "project-1",
    manifest: fixtureContext.manifest("unknown-candidate"),
  });

  fixtureContext.assert.equal(result.status, "not_applied");
  fixtureContext.assert.equal(exchangeCalls, 1);
  fixtureContext.assert.deepEqual(await fixtureContext.readManifest(root), prior);
  fixtureContext.assert.ok(await fixtureContext.fs.readFile(fixtureContext.path.join(root, result.candidateRelativePath)));
});
