const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { after, before, test } = require("node:test");
const { promisify } = require("node:util");

const {
  MAX_SAFE_FILESYSTEM_OUTPUT_BYTES,
  createSafeFilesystemCommandExecutor,
} = require("../../code/packages/platform-macos/src/safe-filesystem-command-executor.cjs");
const {
  MacOSSafeFilesystem,
} = require("../../code/packages/platform-macos/src/safe-filesystem.cjs");
const {
  MANIFEST_RELATIVE_PATH,
  SafeTransactionMetadataError,
  SafeTransactionMetadataStore,
  TRANSACTION_PHASES,
  createTransactionRecord,
  requireStorageRelativePath,
} = require("../../code/packages/storage/src/safe-transaction-metadata.cjs");

const execFileAsync = promisify(execFile);
const nativeSourcePath = path.resolve(
  __dirname,
  "../../code/packages/platform-macos/native/docnest-safe-filesystem.c",
);
let buildDirectory;
let helperExecutable;

before(async () => {
  buildDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-12b1-native-build-"));
  helperExecutable = path.join(buildDirectory, "docnest-safe-filesystem");
  await execFileAsync("/usr/bin/xcrun", [
    "clang",
    "-std=c11",
    "-Wall",
    "-Wextra",
    "-Werror",
    "-Wpedantic",
    "-Wconversion",
    "-Wshadow",
    "-Wformat=2",
    "-Wstrict-prototypes",
    "-Wmissing-prototypes",
    nativeSourcePath,
    "-o",
    helperExecutable,
  ], {
    encoding: "utf8",
    maxBuffer: MAX_SAFE_FILESYSTEM_OUTPUT_BYTES,
    shell: false,
  });
});

after(async () => {
  if (buildDirectory) await fs.rm(buildDirectory, { recursive: true, force: true });
});

function hash(value) {
  return createHash("sha256").update(value).digest("hex");
}

async function temporaryStorage(t) {
  const created = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-12b1-"));
  const root = await fs.realpath(created);
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

function nativeSafeFilesystem(root) {
  return new MacOSSafeFilesystem({
    rootPath: root,
    helperExecutable,
    executor: createSafeFilesystemCommandExecutor(helperExecutable),
  });
}

function wrappedSafeFilesystem(native, overrides = {}) {
  return {
    inspectEntry: native.inspectEntry.bind(native),
    publishExclusive: overrides.publishExclusive
      || native.publishExclusive.bind(native),
    exchangeEntries: overrides.exchangeEntries
      || native.exchangeEntries.bind(native),
  };
}

function createStore(root, options = {}) {
  let sequence = 0;
  const native = nativeSafeFilesystem(root);
  const safeFilesystem = wrappedSafeFilesystem(native, options.safeFilesystem || {});
  return {
    native,
    store: new SafeTransactionMetadataStore({
      safeFilesystemFactory: async () => safeFilesystem,
      randomId: () => `stage-${++sequence}`,
      ...(options.checkpoint ? { checkpoint: options.checkpoint } : {}),
    }),
  };
}

function manifest(label) {
  return {
    version: 1,
    pages: [{
      projectId: "project-1",
      pageId: `page-${label}`,
      ownershipId: `ownership-${label}`,
      targetRelativePath: `pages/${label}/index.md`,
      generatedHash: hash(`markdown:${label}`),
    }],
    projects: [],
  };
}

function manifestBytes(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

async function seedManifest(root, value) {
  await fs.mkdir(path.join(root, ".docnest"), { mode: 0o700 });
  await fs.writeFile(path.join(root, MANIFEST_RELATIVE_PATH), manifestBytes(value), {
    encoding: "utf8",
    mode: 0o600,
  });
}

async function readManifest(root) {
  return JSON.parse(await fs.readFile(path.join(root, MANIFEST_RELATIVE_PATH), "utf8"));
}

async function publishedRecords(root, transactionId) {
  const directory = path.join(root, ".docnest", "transactions", transactionId);
  const names = (await fs.readdir(directory))
    .filter((name) => /^\d{4}-/.test(name))
    .sort();
  return Promise.all(names.map(async (name) => JSON.parse(
    await fs.readFile(path.join(directory, name), "utf8"),
  )));
}

function fakeEvidence(seed, inode = "1") {
  return {
    sha256: hash(seed),
    identity: { type: "file", device: "1", inode, size: String(Buffer.byteLength(seed)) },
  };
}

function preparedRecord(transactionId = "tx-record") {
  return createTransactionRecord({
    schemaVersion: 1,
    transactionId,
    recordSequence: 1,
    operation: "manifest_create",
    projectId: "project-1",
    pageId: "page-1",
    ownershipGeneration: "generation-1",
    paths: {
      manifestRelativePath: ".docnest/manifest.json",
      candidateRelativePath: `.docnest/quarantine/${transactionId}-manifest.json`,
    },
    expectedPriorEvidence: null,
    candidateEvidence: fakeEvidence("candidate"),
    phase: "prepared",
    mutationState: "not_applied",
    durability: "not_attempted",
  });
}

function unknownError() {
  return Object.assign(new Error("synthetic private executor detail"), {
    mutationState: "unknown",
    durability: "unknown",
  });
}

test("first immutable transaction record publishes exclusively", async (t) => {
  const root = await temporaryStorage(t);
  const { store } = createStore(root);
  const record = preparedRecord();

  const result = await store.publishRecord({ storageRoot: root, record });

  assert.equal(result.relativePath, ".docnest/transactions/tx-record/0001-prepared.json");
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(root, result.relativePath), "utf8")), record);
});

test("transaction-record collision preserves existing record and staged candidate", async (t) => {
  const root = await temporaryStorage(t);
  const first = createStore(root).store;
  const second = createStore(root).store;
  const record = preparedRecord("tx-collision");
  await first.publishRecord({ storageRoot: root, record });
  const target = path.join(root, ".docnest/transactions/tx-collision/0001-prepared.json");
  const before = await fs.readFile(target);

  await assert.rejects(
    second.publishRecord({ storageRoot: root, record }),
    (error) => error instanceof SafeTransactionMetadataError
      && error.code === "TRANSACTION_COLLISION"
      && error.mutationState === "not_applied",
  );

  assert.deepEqual(await fs.readFile(target), before);
  const names = await fs.readdir(path.dirname(target));
  assert.ok(names.some((name) => name.startsWith(".stage-")));
});

test("transaction record is versioned evidence and contains no private content", () => {
  const record = preparedRecord("tx-private-check");
  const serialized = JSON.stringify(record);

  assert.equal(record.schemaVersion, 1);
  assert.equal(record.phase, "prepared");
  assert.doesNotMatch(serialized, /markdown|asset bytes|secret-token|signed-url|credential/i);
  assert.deepEqual(Object.keys(record).sort(), [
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

test("malformed transaction records and unsupported versions or phases fail closed", async (t) => {
  assert.throws(
    () => createTransactionRecord({ ...preparedRecord(), schemaVersion: 2 }),
    (error) => error.code === "INVALID_TRANSACTION",
  );
  assert.throws(
    () => createTransactionRecord({ ...preparedRecord(), phase: "future_phase" }),
    (error) => error.code === "INVALID_TRANSACTION",
  );

  const root = await temporaryStorage(t);
  const { store } = createStore(root);
  await store.publishRecord({ storageRoot: root, record: preparedRecord("tx-malformed") });
  const directory = path.join(root, ".docnest/transactions/tx-malformed");
  await fs.writeFile(path.join(directory, "0002-future_phase.json"), "{malformed", "utf8");
  await assert.rejects(
    store.reconstruct({ storageRoot: root }),
    (error) => error.code === "INVALID_TRANSACTION",
  );
});

test("reconstruction reads a valid pending prepared transaction", async (t) => {
  const root = await temporaryStorage(t);
  const { store } = createStore(root);
  const record = preparedRecord("tx-reconstruct");
  await store.publishRecord({ storageRoot: root, record });

  const reconstructed = await store.reconstruct({ storageRoot: root });

  assert.equal(reconstructed.length, 1);
  assert.deepEqual(reconstructed[0].latestRecord, record);
});

test("first manifest creation publishes exclusively after durable intent", async (t) => {
  const root = await temporaryStorage(t);
  let intentObserved = false;
  const native = nativeSafeFilesystem(root);
  const store = new SafeTransactionMetadataStore({
    safeFilesystemFactory: async () => wrappedSafeFilesystem(native, {
      async publishExclusive(source, destination) {
        if (destination === MANIFEST_RELATIVE_PATH) {
          const intent = path.join(
            root,
            ".docnest/transactions/tx-create/0001-prepared.json",
          );
          intentObserved = JSON.parse(await fs.readFile(intent, "utf8")).phase === "prepared";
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
    manifest: manifest("first"),
  });

  assert.equal(result.status, "applied");
  assert.equal(intentObserved, true);
  assert.deepEqual(await readManifest(root), manifest("first"));
  assert.equal((await publishedRecords(root, "tx-create")).at(-1).phase, "manifest_advanced");
});

test("manifest appearing after absence observation survives and candidate remains recoverable", async (t) => {
  const root = await temporaryStorage(t);
  const concurrent = manifest("concurrent");
  const { store } = createStore(root, {
    checkpoint: async (name) => {
      if (name === "before_manifest_mutation") {
        await fs.writeFile(
          path.join(root, MANIFEST_RELATIVE_PATH),
          manifestBytes(concurrent),
          { encoding: "utf8", mode: 0o600 },
        );
      }
    },
  });

  const result = await store.publishManifest({
    storageRoot: root,
    transactionId: "tx-create-race",
    projectId: "project-1",
    manifest: manifest("candidate"),
  });

  assert.equal(result.status, "not_applied");
  assert.deepEqual(await readManifest(root), concurrent);
  assert.deepEqual(
    JSON.parse(await fs.readFile(path.join(root, result.candidateRelativePath), "utf8")),
    manifest("candidate"),
  );
});

test("valid prior manifest exchanges atomically and remains captured", async (t) => {
  const root = await temporaryStorage(t);
  const prior = manifest("prior");
  const next = manifest("next");
  await seedManifest(root, prior);
  const { store } = createStore(root);

  const result = await store.publishManifest({
    storageRoot: root,
    transactionId: "tx-replace",
    projectId: "project-1",
    manifest: next,
  });

  assert.equal(result.status, "applied");
  assert.deepEqual(await readManifest(root), next);
  assert.deepEqual(
    JSON.parse(await fs.readFile(path.join(root, result.capturedRelativePath), "utf8")),
    prior,
  );
});

test("intervening manifest before exchange is detected and every object is preserved", async (t) => {
  const root = await temporaryStorage(t);
  const prior = manifest("prior-race");
  const intervening = manifest("intervening");
  const next = manifest("next-race");
  await seedManifest(root, prior);
  const preservedPrior = path.join(root, ".docnest", "external-preserved-prior.json");
  const { store } = createStore(root, {
    checkpoint: async (name) => {
      if (name === "before_manifest_mutation") {
        await fs.rename(path.join(root, MANIFEST_RELATIVE_PATH), preservedPrior);
        await fs.writeFile(
          path.join(root, MANIFEST_RELATIVE_PATH),
          manifestBytes(intervening),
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

  assert.equal(result.status, "unresolved");
  assert.notEqual((await publishedRecords(root, "tx-replace-race")).at(-1).phase,
    TRANSACTION_PHASES.MANIFEST_ADVANCED);
  assert.deepEqual(await readManifest(root), next);
  assert.deepEqual(JSON.parse(await fs.readFile(preservedPrior, "utf8")), prior);
  assert.deepEqual(
    JSON.parse(await fs.readFile(
      path.join(root, ".docnest/quarantine/tx-replace-race-manifest.json"),
      "utf8",
    )),
    intervening,
  );
});

test("malformed displaced manifest is preserved without clean acceptance", async (t) => {
  const root = await temporaryStorage(t);
  const prior = manifest("prior-malformed-race");
  const next = manifest("next-malformed-race");
  const malformed = Buffer.from("{malformed unexpected manifest bytes", "utf8");
  await seedManifest(root, prior);
  const preservedPrior = path.join(root, ".docnest", "external-prior.json");
  const { store } = createStore(root, {
    checkpoint: async (name) => {
      if (name === "before_manifest_mutation") {
        await fs.rename(path.join(root, MANIFEST_RELATIVE_PATH), preservedPrior);
        await fs.writeFile(path.join(root, MANIFEST_RELATIVE_PATH), malformed, { mode: 0o600 });
      }
    },
  });

  const result = await store.publishManifest({
    storageRoot: root,
    transactionId: "tx-malformed-displaced",
    projectId: "project-1",
    manifest: next,
  });

  assert.equal(result.status, "unresolved");
  assert.deepEqual(await fs.readFile(
    path.join(root, ".docnest/quarantine/tx-malformed-displaced-manifest.json"),
  ), malformed);
  assert.deepEqual(JSON.parse(await fs.readFile(preservedPrior, "utf8")), prior);
  assert.equal((await publishedRecords(root, "tx-malformed-displaced")).at(-1).phase,
    "mutation_applied");
});

test("UNKNOWN with candidate provably active reconciles forward without retry", async (t) => {
  const root = await temporaryStorage(t);
  const native = nativeSafeFilesystem(root);
  let manifestCalls = 0;
  const store = new SafeTransactionMetadataStore({
    safeFilesystemFactory: async () => wrappedSafeFilesystem(native, {
      async publishExclusive(source, destination) {
        if (destination !== MANIFEST_RELATIVE_PATH) {
          return native.publishExclusive(source, destination);
        }
        manifestCalls += 1;
        await native.publishExclusive(source, destination);
        throw unknownError();
      },
    }),
    randomId: (() => { let id = 0; return () => `stage-${++id}`; })(),
  });

  const result = await store.publishManifest({
    storageRoot: root,
    transactionId: "tx-unknown-applied",
    projectId: "project-1",
    manifest: manifest("unknown-applied"),
  });

  assert.equal(result.status, "applied");
  assert.equal(result.reconciled, true);
  assert.equal(manifestCalls, 1);
  assert.deepEqual(await readManifest(root), manifest("unknown-applied"));
});

test("UNKNOWN with prior still active reconciles not_applied without retry", async (t) => {
  const root = await temporaryStorage(t);
  const prior = manifest("unknown-prior");
  await seedManifest(root, prior);
  const native = nativeSafeFilesystem(root);
  let exchangeCalls = 0;
  const store = new SafeTransactionMetadataStore({
    safeFilesystemFactory: async () => wrappedSafeFilesystem(native, {
      async exchangeEntries() {
        exchangeCalls += 1;
        throw unknownError();
      },
    }),
    randomId: (() => { let id = 0; return () => `stage-${++id}`; })(),
  });

  const result = await store.publishManifest({
    storageRoot: root,
    transactionId: "tx-unknown-not-applied",
    projectId: "project-1",
    manifest: manifest("unknown-candidate"),
  });

  assert.equal(result.status, "not_applied");
  assert.equal(exchangeCalls, 1);
  assert.deepEqual(await readManifest(root), prior);
  assert.ok(await fs.readFile(path.join(root, result.candidateRelativePath)));
});

test("UNKNOWN ambiguous object state remains unresolved and is never retried", async (t) => {
  const root = await temporaryStorage(t);
  const prior = manifest("ambiguous-prior");
  const next = manifest("ambiguous-next");
  await seedManifest(root, prior);
  const native = nativeSafeFilesystem(root);
  const externallyPreservedCandidate = path.join(root, ".docnest", "external-candidate.json");
  let exchangeCalls = 0;
  const store = new SafeTransactionMetadataStore({
    safeFilesystemFactory: async () => wrappedSafeFilesystem(native, {
      async exchangeEntries(source, destination) {
        exchangeCalls += 1;
        await native.exchangeEntries(source, destination);
        await fs.rename(path.join(root, destination), externallyPreservedCandidate);
        await fs.writeFile(
          path.join(root, destination),
          manifestBytes(manifest("unexpected-active")),
          { encoding: "utf8", mode: 0o600 },
        );
        throw unknownError();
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

  assert.equal(result.status, "unresolved");
  assert.equal(result.mutationState, "unknown");
  assert.equal(exchangeCalls, 1);
  assert.deepEqual(JSON.parse(await fs.readFile(externallyPreservedCandidate, "utf8")), next);
  assert.deepEqual(
    JSON.parse(await fs.readFile(
      path.join(root, ".docnest/quarantine/tx-unknown-ambiguous-manifest.json"),
      "utf8",
    )),
    prior,
  );
});

test("post-mutation durability failure remains applied and failed", async (t) => {
  const root = await temporaryStorage(t);
  const native = nativeSafeFilesystem(root);
  const store = new SafeTransactionMetadataStore({
    safeFilesystemFactory: async () => wrappedSafeFilesystem(native, {
      async publishExclusive(source, destination) {
        if (destination !== MANIFEST_RELATIVE_PATH) {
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
    manifest: manifest("durability-failed"),
  });

  assert.equal(result.status, "applied");
  assert.equal(result.mutationState, "applied");
  assert.equal(result.durability, "failed");
  assert.equal((await publishedRecords(root, "tx-durability-failed")).at(-1).durability, "failed");
});

test("interruption after durable intent reconstructs and recovers without manifest mutation", async (t) => {
  const root = await temporaryStorage(t);
  const first = createStore(root, {
    checkpoint: async (name) => {
      if (name === "after_transaction_intent_publication") throw new Error("synthetic stop");
    },
  }).store;

  await assert.rejects(first.publishManifest({
    storageRoot: root,
    transactionId: "tx-restart-not-applied",
    projectId: "project-1",
    manifest: manifest("restart-not-applied"),
  }), /synthetic stop/);

  const second = createStore(root).store;
  const reconstructed = await second.reconstruct({ storageRoot: root });
  assert.equal(reconstructed[0].latestRecord.phase, "prepared");
  const recovery = await second.recover({ storageRoot: root });
  assert.equal(recovery[0].status, "not_applied");
  await assert.rejects(fs.access(path.join(root, MANIFEST_RELATIVE_PATH)));
});

test("interruption immediately before manifest mutation leaves only prepared evidence", async (t) => {
  const root = await temporaryStorage(t);
  const { store } = createStore(root, {
    checkpoint: async (name) => {
      if (name === "before_manifest_mutation") throw new Error("before mutation stop");
    },
  });

  await assert.rejects(store.publishManifest({
    storageRoot: root,
    transactionId: "tx-before-mutation-stop",
    projectId: "project-1",
    manifest: manifest("before-mutation-stop"),
  }), /before mutation stop/);

  assert.equal((await publishedRecords(root, "tx-before-mutation-stop")).at(-1).phase, "prepared");
  await assert.rejects(fs.access(path.join(root, MANIFEST_RELATIVE_PATH)));
  assert.deepEqual(
    JSON.parse(await fs.readFile(
      path.join(root, ".docnest/quarantine/tx-before-mutation-stop-manifest.json"),
      "utf8",
    )),
    manifest("before-mutation-stop"),
  );
});

test("interruption immediately after manifest mutation is recoverable from prepared evidence", async (t) => {
  const root = await temporaryStorage(t);
  const next = manifest("after-mutation-stop");
  const { store } = createStore(root, {
    checkpoint: async (name) => {
      if (name === "after_manifest_mutation") throw new Error("after mutation stop");
    },
  });

  await assert.rejects(store.publishManifest({
    storageRoot: root,
    transactionId: "tx-after-mutation-stop",
    projectId: "project-1",
    manifest: next,
  }), /after mutation stop/);

  assert.equal((await publishedRecords(root, "tx-after-mutation-stop")).at(-1).phase, "prepared");
  assert.deepEqual(await readManifest(root), next);
  const recovery = await createStore(root).store.recover({ storageRoot: root });
  assert.equal(recovery[0].status, "recovered");
});

test("interruption after native APPLIED recovers forward from exact object evidence", async (t) => {
  const root = await temporaryStorage(t);
  const first = createStore(root, {
    checkpoint: async (name) => {
      if (name === "after_native_applied_before_record") throw new Error("synthetic stop");
    },
  }).store;
  const next = manifest("restart-applied");

  await assert.rejects(first.publishManifest({
    storageRoot: root,
    transactionId: "tx-restart-applied",
    projectId: "project-1",
    manifest: next,
  }), /synthetic stop/);

  const second = createStore(root).store;
  const recovery = await second.recover({ storageRoot: root });
  assert.equal(recovery[0].status, "recovered");
  assert.deepEqual(await readManifest(root), next);
  assert.equal((await publishedRecords(root, "tx-restart-applied")).at(-1).phase,
    "manifest_advanced");
});

test("manifest is not accepted when verification is interrupted", async (t) => {
  const root = await temporaryStorage(t);
  const { store } = createStore(root, {
    checkpoint: async (name) => {
      if (name === "during_manifest_verification") throw new Error("verification interrupted");
    },
  });

  await assert.rejects(store.publishManifest({
    storageRoot: root,
    transactionId: "tx-verify-stop",
    projectId: "project-1",
    manifest: manifest("verify-stop"),
  }), /verification interrupted/);
  const records = await publishedRecords(root, "tx-verify-stop");
  assert.equal(records.at(-1).phase, "mutation_applied");
  assert.equal(records.some((record) => record.phase === "manifest_advanced"), false);
});

test("canonical user paths reject reserved metadata while explicit internal paths are accepted", () => {
  assert.equal(requireStorageRelativePath("pages/one/index.md"), "pages/one/index.md");
  assert.equal(
    requireStorageRelativePath(".docnest/transactions/tx/record.json", { internal: true }),
    ".docnest/transactions/tx/record.json",
  );
  assert.throws(
    () => requireStorageRelativePath(".docnest/manifest.json"),
    (error) => error.code === "RESERVED_PATH",
  );
  for (const invalid of ["pages//x", "pages/./x", "pages/../x", "pages\\x", "e\u0301.md"] ) {
    assert.throws(
      () => requireStorageRelativePath(invalid),
      (error) => error.code === "INVALID_PATH",
    );
  }
});

test("12B1 production path has no destructive cleanup, rename fallback, or external services", async () => {
  const source = await fs.readFile(
    path.resolve(__dirname, "../../code/packages/storage/src/safe-transaction-metadata.cjs"),
    "utf8",
  );
  assert.doesNotMatch(source, /\b(?:unlink|rename|copyFile)\s*\(|\.rm\s*\(/);
  assert.doesNotMatch(source, /@notionhq|Keychain|security\s|\/Volumes|electron|fetch\s*\(|\.env/i);
  assert.doesNotMatch(source, /safe-page-commit-intent|commitBundle|relocatePage|removeManagedPage/);
});
