/*
 * Purpose: Checks safe transaction metadata behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const fixtureContext = require('../helpers/safe-transaction-metadata-fixture.cjs');


fixtureContext.test("first immutable transaction record publishes exclusively", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const { store } = fixtureContext.createStore(root);
  const record = fixtureContext.preparedRecord();

  const result = await store.publishRecord({ storageRoot: root, record });

  fixtureContext.assert.equal(result.relativePath, ".docnest/transactions/tx-record/0001-prepared.json");
  fixtureContext.assert.deepEqual(JSON.parse(await fixtureContext.fs.readFile(fixtureContext.path.join(root, result.relativePath), "utf8")), record);
});


fixtureContext.test("transaction record is versioned evidence and contains no private content", () => {
  const record = fixtureContext.preparedRecord("tx-private-check");
  const serialized = JSON.stringify(record);

  fixtureContext.assert.equal(record.schemaVersion, 1);
  fixtureContext.assert.equal(record.phase, "prepared");
  fixtureContext.assert.doesNotMatch(serialized, /markdown|asset bytes|secret-token|signed-url|credential/i);
  fixtureContext.assert.deepEqual(Object.keys(record).sort(), [
    "candidateEvidence",
    "durability",
    "expectedPriorEvidence",
    "mutationState",
    "operation",
    "ownershipGeneration",
    "pageId",
    "paths",
    "phase",
    "projectId",
    "recordSequence",
    "schemaVersion",
    "transactionId",
  ]);
});


fixtureContext.test("first manifest creation publishes exclusively after durable intent", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  let intentObserved = false;
  const native = fixtureContext.nativeSafeFilesystem(root);
  const store = new fixtureContext.SafeTransactionMetadataStore({
    safeFilesystemFactory: async () => fixtureContext.wrappedSafeFilesystem(native, {
      async publishExclusive(source, destination) {
        if (destination === fixtureContext.MANIFEST_RELATIVE_PATH) {
          const intent = fixtureContext.path.join(
            root,
            ".docnest/transactions/tx-create/0001-prepared.json",
          );
          intentObserved = JSON.parse(await fixtureContext.fs.readFile(intent, "utf8")).phase === "prepared";
        }
        return native.publishExclusive(source, destination);
      },
    }),
    randomId: (() => { let id = 0; return () => `stage-${++id}`; })(),
  });

  const result = await store.publishManifest({
    storageRoot: root,
    transactionId: "tx-create",
    projectId: "project-1",
    manifest: fixtureContext.manifest("first"),
  });

  fixtureContext.assert.equal(result.status, "applied");
  fixtureContext.assert.equal(intentObserved, true);
  fixtureContext.assert.deepEqual(await fixtureContext.readManifest(root), fixtureContext.manifest("first"));
  fixtureContext.assert.equal((await fixtureContext.publishedRecords(root, "tx-create")).at(-1).phase, "manifest_advanced");
});


fixtureContext.test("valid prior manifest exchanges atomically and remains captured", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const prior = fixtureContext.manifest("prior");
  const next = fixtureContext.manifest("next");
  await fixtureContext.seedManifest(root, prior);
  const { store } = fixtureContext.createStore(root);

  const result = await store.publishManifest({
    storageRoot: root,
    transactionId: "tx-replace",
    projectId: "project-1",
    manifest: next,
  });

  fixtureContext.assert.equal(result.status, "applied");
  fixtureContext.assert.deepEqual(await fixtureContext.readManifest(root), next);
  fixtureContext.assert.deepEqual(
    JSON.parse(await fixtureContext.fs.readFile(fixtureContext.path.join(root, result.capturedRelativePath), "utf8")),
    prior,
  );
});


fixtureContext.test("intervening manifest before exchange is detected and every object is preserved", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const prior = fixtureContext.manifest("prior-race");
  const intervening = fixtureContext.manifest("intervening");
  const next = fixtureContext.manifest("next-race");
  await fixtureContext.seedManifest(root, prior);
  const preservedPrior = fixtureContext.path.join(root, ".docnest", "external-preserved-prior.json");
  const { store } = fixtureContext.createStore(root, {
    checkpoint: async (name) => {
      if (name === "before_manifest_mutation") {
        await fixtureContext.fs.rename(fixtureContext.path.join(root, fixtureContext.MANIFEST_RELATIVE_PATH), preservedPrior);
        await fixtureContext.fs.writeFile(
          fixtureContext.path.join(root, fixtureContext.MANIFEST_RELATIVE_PATH),
          fixtureContext.manifestBytes(intervening),
          { encoding: "utf8", mode: 0o600 },
        );
      }
    },
  });

  const result = await store.publishManifest({
    storageRoot: root,
    transactionId: "tx-replace-race",
    projectId: "project-1",
    manifest: next,
  });

  fixtureContext.assert.equal(result.status, "unresolved");
  fixtureContext.assert.notEqual((await fixtureContext.publishedRecords(root, "tx-replace-race")).at(-1).phase,
    fixtureContext.TRANSACTION_PHASES.MANIFEST_ADVANCED);
  fixtureContext.assert.deepEqual(await fixtureContext.readManifest(root), next);
  fixtureContext.assert.deepEqual(JSON.parse(await fixtureContext.fs.readFile(preservedPrior, "utf8")), prior);
  fixtureContext.assert.deepEqual(
    JSON.parse(await fixtureContext.fs.readFile(
      fixtureContext.path.join(root, ".docnest/quarantine/tx-replace-race-manifest.json"),
      "utf8",
    )),
    intervening,
  );
});
