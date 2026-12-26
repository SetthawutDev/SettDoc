/*
 * Purpose: Checks safe transaction metadata.core behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const fixtureContext = require('../helpers/safe-transaction-metadata-fixture.cjs');


fixtureContext.test("transaction-record collision preserves existing record and staged candidate", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const first = fixtureContext.createStore(root).store;
  const second = fixtureContext.createStore(root).store;
  const record = fixtureContext.preparedRecord("tx-collision");
  await first.publishRecord({ storageRoot: root, record });
  const target = fixtureContext.path.join(root, ".docnest/transactions/tx-collision/0001-prepared.json");
  const before = await fixtureContext.fs.readFile(target);

  await fixtureContext.assert.rejects(
    second.publishRecord({ storageRoot: root, record }),
    (error) => error instanceof fixtureContext.SafeTransactionMetadataError
      && error.code === "TRANSACTION_COLLISION"
      && error.mutationState === "not_applied",
  );

  fixtureContext.assert.deepEqual(await fixtureContext.fs.readFile(target), before);
  const names = await fixtureContext.fs.readdir(fixtureContext.path.dirname(target));
  fixtureContext.assert.ok(names.some((name) => name.startsWith(".stage-")));
});


fixtureContext.test("malformed transaction records and unsupported versions or phases fail closed", async (t) => {
  fixtureContext.assert.throws(
    () => fixtureContext.createTransactionRecord({ ...fixtureContext.preparedRecord(), schemaVersion: 2 }),
    (error) => error.code === "INVALID_TRANSACTION",
  );
  fixtureContext.assert.throws(
    () => fixtureContext.createTransactionRecord({ ...fixtureContext.preparedRecord(), phase: "future_phase" }),
    (error) => error.code === "INVALID_TRANSACTION",
  );

  const root = await fixtureContext.temporaryStorage(t);
  const { store } = fixtureContext.createStore(root);
  await store.publishRecord({ storageRoot: root, record: fixtureContext.preparedRecord("tx-malformed") });
  const directory = fixtureContext.path.join(root, ".docnest/transactions/tx-malformed");
  await fixtureContext.fs.writeFile(fixtureContext.path.join(directory, "0002-future_phase.json"), "{malformed", "utf8");
  await fixtureContext.assert.rejects(
    store.reconstruct({ storageRoot: root }),
    (error) => error.code === "INVALID_TRANSACTION",
  );
});


fixtureContext.test("reconstruction reads a valid pending prepared transaction", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const { store } = fixtureContext.createStore(root);
  const record = fixtureContext.preparedRecord("tx-reconstruct");
  await store.publishRecord({ storageRoot: root, record });

  const reconstructed = await store.reconstruct({ storageRoot: root });

  fixtureContext.assert.equal(reconstructed.length, 1);
  fixtureContext.assert.deepEqual(reconstructed[0].latestRecord, record);
});


fixtureContext.test("malformed displaced manifest is preserved without clean acceptance", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const prior = fixtureContext.manifest("prior-malformed-race");
  const next = fixtureContext.manifest("next-malformed-race");
  const malformed = Buffer.from("{malformed unexpected manifest bytes", "utf8");
  await fixtureContext.seedManifest(root, prior);
  const preservedPrior = fixtureContext.path.join(root, ".docnest", "external-prior.json");
  const { store } = fixtureContext.createStore(root, {
    checkpoint: async (name) => {
      if (name === "before_manifest_mutation") {
        await fixtureContext.fs.rename(fixtureContext.path.join(root, fixtureContext.MANIFEST_RELATIVE_PATH), preservedPrior);
        await fixtureContext.fs.writeFile(fixtureContext.path.join(root, fixtureContext.MANIFEST_RELATIVE_PATH), malformed, { mode: 0o600 });
      }
    },
  });

  const result = await store.publishManifest({
    storageRoot: root,
    transactionId: "tx-malformed-displaced",
    projectId: "project-1",
    manifest: next,
  });

  fixtureContext.assert.equal(result.status, "unresolved");
  fixtureContext.assert.deepEqual(await fixtureContext.fs.readFile(
    fixtureContext.path.join(root, ".docnest/quarantine/tx-malformed-displaced-manifest.json"),
  ), malformed);
  fixtureContext.assert.deepEqual(JSON.parse(await fixtureContext.fs.readFile(preservedPrior, "utf8")), prior);
  fixtureContext.assert.equal((await fixtureContext.publishedRecords(root, "tx-malformed-displaced")).at(-1).phase,
    "mutation_applied");
});


fixtureContext.test("UNKNOWN ambiguous object state remains unresolved and is never retried", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const prior = fixtureContext.manifest("ambiguous-prior");
  const next = fixtureContext.manifest("ambiguous-next");
  await fixtureContext.seedManifest(root, prior);
  const native = fixtureContext.nativeSafeFilesystem(root);
  const externallyPreservedCandidate = fixtureContext.path.join(root, ".docnest", "external-candidate.json");
  let exchangeCalls = 0;
  const store = new fixtureContext.SafeTransactionMetadataStore({
    safeFilesystemFactory: async () => fixtureContext.wrappedSafeFilesystem(native, {
      async exchangeEntries(source, destination) {
        exchangeCalls += 1;
        await native.exchangeEntries(source, destination);
        await fixtureContext.fs.rename(fixtureContext.path.join(root, destination), externallyPreservedCandidate);
        await fixtureContext.fs.writeFile(
          fixtureContext.path.join(root, destination),
          fixtureContext.manifestBytes(fixtureContext.manifest("unexpected-active")),
          { encoding: "utf8", mode: 0o600 },
        );
        throw fixtureContext.unknownError();
      },
    }),
    randomId: (() => { let id = 0; return () => `stage-${++id}`; })(),
  });

  const result = await store.publishManifest({
    storageRoot: root,
    transactionId: "tx-unknown-ambiguous",
    projectId: "project-1",
    manifest: next,
  });

  fixtureContext.assert.equal(result.status, "unresolved");
  fixtureContext.assert.equal(result.mutationState, "unknown");
  fixtureContext.assert.equal(exchangeCalls, 1);
  fixtureContext.assert.deepEqual(JSON.parse(await fixtureContext.fs.readFile(externallyPreservedCandidate, "utf8")), next);
  fixtureContext.assert.deepEqual(
    JSON.parse(await fixtureContext.fs.readFile(
      fixtureContext.path.join(root, ".docnest/quarantine/tx-unknown-ambiguous-manifest.json"),
      "utf8",
    )),
    prior,
  );
});
