/*
 * Purpose: Provides per-worker setup, live hook-owned resources, and shared fixture utilities for the related split behavior suites.
 * Used by:
 *   - tests/engine/safe-transaction-metadata.core.test.cjs
 *   - tests/engine/safe-transaction-metadata.paths.test.cjs
 *   - tests/engine/safe-transaction-metadata.recovery.test.cjs
 *   - tests/engine/safe-transaction-metadata.scheduling.test.cjs
 *   - tests/engine/safe-transaction-metadata.test.cjs
 */

const { nativeHelperSources } = require("../../packages/platform-macos/src/native-helper-sources.cjs");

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
} = require("../../packages/platform-macos/src/safe-filesystem-command-executor.cjs");

const {
  MacOSSafeFilesystem,
} = require("../../packages/platform-macos/src/safe-filesystem.cjs");

const {
  MANIFEST_RELATIVE_PATH,
  SafeTransactionMetadataError,
  SafeTransactionMetadataStore,
  TRANSACTION_PHASES,
  createTransactionRecord,
  requireStorageRelativePath,
} = require("../../packages/storage/src/safe-transaction-metadata.cjs");


const execFileAsync = promisify(execFile);

const nativeSourcePath = path.resolve(
  __dirname,
  "../../packages/platform-macos/native/docnest-safe-filesystem.c",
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
    ...nativeHelperSources(nativeSourcePath),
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
// Getters retain live hook-owned resources; each test worker has its own fixture module.
Object.defineProperties(module.exports, {
  nativeHelperSources: { enumerable: true, get: () => nativeHelperSources },
  assert: { enumerable: true, get: () => assert },
  execFile: { enumerable: true, get: () => execFile },
  createHash: { enumerable: true, get: () => createHash },
  fs: { enumerable: true, get: () => fs },
  os: { enumerable: true, get: () => os },
  path: { enumerable: true, get: () => path },
  after: { enumerable: true, get: () => after },
  before: { enumerable: true, get: () => before },
  test: { enumerable: true, get: () => test },
  promisify: { enumerable: true, get: () => promisify },
  MAX_SAFE_FILESYSTEM_OUTPUT_BYTES: { enumerable: true, get: () => MAX_SAFE_FILESYSTEM_OUTPUT_BYTES },
  createSafeFilesystemCommandExecutor: { enumerable: true, get: () => createSafeFilesystemCommandExecutor },
  MacOSSafeFilesystem: { enumerable: true, get: () => MacOSSafeFilesystem },
  MANIFEST_RELATIVE_PATH: { enumerable: true, get: () => MANIFEST_RELATIVE_PATH },
  SafeTransactionMetadataError: { enumerable: true, get: () => SafeTransactionMetadataError },
  SafeTransactionMetadataStore: { enumerable: true, get: () => SafeTransactionMetadataStore },
  TRANSACTION_PHASES: { enumerable: true, get: () => TRANSACTION_PHASES },
  createTransactionRecord: { enumerable: true, get: () => createTransactionRecord },
  requireStorageRelativePath: { enumerable: true, get: () => requireStorageRelativePath },
  execFileAsync: { enumerable: true, get: () => execFileAsync },
  nativeSourcePath: { enumerable: true, get: () => nativeSourcePath },
  buildDirectory: { enumerable: true, get: () => buildDirectory, set: value => { buildDirectory = value; } },
  helperExecutable: { enumerable: true, get: () => helperExecutable, set: value => { helperExecutable = value; } },
  hash: { enumerable: true, get: () => hash },
  temporaryStorage: { enumerable: true, get: () => temporaryStorage },
  nativeSafeFilesystem: { enumerable: true, get: () => nativeSafeFilesystem },
  wrappedSafeFilesystem: { enumerable: true, get: () => wrappedSafeFilesystem },
  createStore: { enumerable: true, get: () => createStore },
  manifest: { enumerable: true, get: () => manifest },
  manifestBytes: { enumerable: true, get: () => manifestBytes },
  seedManifest: { enumerable: true, get: () => seedManifest },
  readManifest: { enumerable: true, get: () => readManifest },
  publishedRecords: { enumerable: true, get: () => publishedRecords },
  fakeEvidence: { enumerable: true, get: () => fakeEvidence },
  preparedRecord: { enumerable: true, get: () => preparedRecord },
  unknownError: { enumerable: true, get: () => unknownError },
});
