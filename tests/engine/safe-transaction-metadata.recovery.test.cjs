/*
 * Purpose: Checks safe transaction metadata.recovery behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const fixtureContext = require('../helpers/safe-transaction-metadata-fixture.cjs');


fixtureContext.test("manifest appearing after absence observation survives and candidate remains recoverable", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const concurrent = fixtureContext.manifest("concurrent");
  const { store } = fixtureContext.createStore(root, {
    checkpoint: async (name) => {
      if (name === "before_manifest_mutation") {
        await fixtureContext.fs.writeFile(
          fixtureContext.path.join(root, fixtureContext.MANIFEST_RELATIVE_PATH),
          fixtureContext.manifestBytes(concurrent),
          { encoding: "utf8", mode: 0o600 },
        );
      }
    },
  });

  const result = await store.publishManifest({
    storageRoot: root,
    transactionId: "tx-create-race",
    projectId: "project-1",
    manifest: fixtureContext.manifest("candidate"),
  });

  fixtureContext.assert.equal(result.status, "not_applied");
  fixtureContext.assert.deepEqual(await fixtureContext.readManifest(root), concurrent);
  fixtureContext.assert.deepEqual(
    JSON.parse(await fixtureContext.fs.readFile(fixtureContext.path.join(root, result.candidateRelativePath), "utf8")),
    fixtureContext.manifest("candidate"),
  );
});


fixtureContext.test("post-mutation durability failure remains applied and failed", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const native = fixtureContext.nativeSafeFilesystem(root);
  const store = new fixtureContext.SafeTransactionMetadataStore({
    safeFilesystemFactory: async () => fixtureContext.wrappedSafeFilesystem(native, {
      async publishExclusive(source, destination) {
        if (destination !== fixtureContext.MANIFEST_RELATIVE_PATH) {
          return native.publishExclusive(source, destination);
        }
        await native.publishExclusive(source, destination);
        throw Object.assign(new Error("synthetic durability failure"), {
          mutationState: "applied",
          durability: "failed",
        });
      },
    }),
    randomId: (() => { let id = 0; return () => `stage-${++id}`; })(),
  });

  const result = await store.publishManifest({
    storageRoot: root,
    transactionId: "tx-durability-failed",
    projectId: "project-1",
    manifest: fixtureContext.manifest("durability-failed"),
  });

  fixtureContext.assert.equal(result.status, "applied");
  fixtureContext.assert.equal(result.mutationState, "applied");
  fixtureContext.assert.equal(result.durability, "failed");
  fixtureContext.assert.equal((await fixtureContext.publishedRecords(root, "tx-durability-failed")).at(-1).durability, "failed");
});


fixtureContext.test("interruption after durable intent reconstructs and recovers without manifest mutation", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const first = fixtureContext.createStore(root, {
    checkpoint: async (name) => {
      if (name === "after_transaction_intent_publication") throw new Error("synthetic stop");
    },
  }).store;

  await fixtureContext.assert.rejects(first.publishManifest({
    storageRoot: root,
    transactionId: "tx-restart-not-applied",
    projectId: "project-1",
    manifest: fixtureContext.manifest("restart-not-applied"),
  }), /synthetic stop/);

  const second = fixtureContext.createStore(root).store;
  const reconstructed = await second.reconstruct({ storageRoot: root });
  fixtureContext.assert.equal(reconstructed[0].latestRecord.phase, "prepared");
  const recovery = await second.recover({ storageRoot: root });
  fixtureContext.assert.equal(recovery[0].status, "not_applied");
  await fixtureContext.assert.rejects(fixtureContext.fs.access(fixtureContext.path.join(root, fixtureContext.MANIFEST_RELATIVE_PATH)));
});


fixtureContext.test("interruption immediately before manifest mutation leaves only prepared evidence", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const { store } = fixtureContext.createStore(root, {
    checkpoint: async (name) => {
      if (name === "before_manifest_mutation") throw new Error("before mutation stop");
    },
  });

  await fixtureContext.assert.rejects(store.publishManifest({
    storageRoot: root,
    transactionId: "tx-before-mutation-stop",
    projectId: "project-1",
    manifest: fixtureContext.manifest("before-mutation-stop"),
  }), /before mutation stop/);

  fixtureContext.assert.equal((await fixtureContext.publishedRecords(root, "tx-before-mutation-stop")).at(-1).phase, "prepared");
  await fixtureContext.assert.rejects(fixtureContext.fs.access(fixtureContext.path.join(root, fixtureContext.MANIFEST_RELATIVE_PATH)));
  fixtureContext.assert.deepEqual(
    JSON.parse(await fixtureContext.fs.readFile(
      fixtureContext.path.join(root, ".docnest/quarantine/tx-before-mutation-stop-manifest.json"),
      "utf8",
    )),
    fixtureContext.manifest("before-mutation-stop"),
  );
});


fixtureContext.test("interruption immediately after manifest mutation is recoverable from prepared evidence", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const next = fixtureContext.manifest("after-mutation-stop");
  const { store } = fixtureContext.createStore(root, {
    checkpoint: async (name) => {
      if (name === "after_manifest_mutation") throw new Error("after mutation stop");
    },
  });

  await fixtureContext.assert.rejects(store.publishManifest({
    storageRoot: root,
    transactionId: "tx-after-mutation-stop",
    projectId: "project-1",
    manifest: next,
  }), /after mutation stop/);

  fixtureContext.assert.equal((await fixtureContext.publishedRecords(root, "tx-after-mutation-stop")).at(-1).phase, "prepared");
  fixtureContext.assert.deepEqual(await fixtureContext.readManifest(root), next);
  const recovery = await fixtureContext.createStore(root).store.recover({ storageRoot: root });
  fixtureContext.assert.equal(recovery[0].status, "recovered");
});


fixtureContext.test("interruption after native APPLIED recovers forward from exact object evidence", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const first = fixtureContext.createStore(root, {
    checkpoint: async (name) => {
      if (name === "after_native_applied_before_record") throw new Error("synthetic stop");
    },
  }).store;
  const next = fixtureContext.manifest("restart-applied");

  await fixtureContext.assert.rejects(first.publishManifest({
    storageRoot: root,
    transactionId: "tx-restart-applied",
    projectId: "project-1",
    manifest: next,
  }), /synthetic stop/);

  const second = fixtureContext.createStore(root).store;
  const recovery = await second.recover({ storageRoot: root });
  fixtureContext.assert.equal(recovery[0].status, "recovered");
  fixtureContext.assert.deepEqual(await fixtureContext.readManifest(root), next);
  fixtureContext.assert.equal((await fixtureContext.publishedRecords(root, "tx-restart-applied")).at(-1).phase,
    "manifest_advanced");
});


fixtureContext.test("manifest is not accepted when verification is interrupted", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const { store } = fixtureContext.createStore(root, {
    checkpoint: async (name) => {
      if (name === "during_manifest_verification") throw new Error("verification interrupted");
    },
  });

  await fixtureContext.assert.rejects(store.publishManifest({
    storageRoot: root,
    transactionId: "tx-verify-stop",
    projectId: "project-1",
    manifest: fixtureContext.manifest("verify-stop"),
  }), /verification interrupted/);
  const records = await fixtureContext.publishedRecords(root, "tx-verify-stop");
  fixtureContext.assert.equal(records.at(-1).phase, "mutation_applied");
  fixtureContext.assert.equal(records.some((record) => record.phase === "manifest_advanced"), false);
});
