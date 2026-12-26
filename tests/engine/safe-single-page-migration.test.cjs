/*
 * Purpose: Checks safe single page migration behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */

const { nativeHelperSources } = require("../../packages/platform-macos/src/native-helper-sources.cjs");
const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { after, before, test } = require("node:test");
const { promisify } = require("node:util");

const { createPageCandidate } = require("../../packages/sync-core/src/page-candidate.cjs");
const {
  MAX_SAFE_FILESYSTEM_OUTPUT_BYTES,
  createSafeFilesystemCommandExecutor,
} = require("../../packages/platform-macos/src/safe-filesystem-command-executor.cjs");
const {
  MacOSSafeFilesystem,
} = require("../../packages/platform-macos/src/safe-filesystem.cjs");
const {
  SafeSinglePageCommitter,
} = require("../../packages/storage/src/safe-single-page-commit.cjs");
const {
  SafePageCommitter,
} = require("../../packages/storage/src/safe-page-commit.cjs");

const execFileAsync = promisify(execFile);
const nativeSourcePath = path.resolve(
  __dirname,
  "../../packages/platform-macos/native/docnest-safe-filesystem.c",
);
let buildDirectory;
let helperExecutable;

before(async () => {
  buildDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-12b2-native-build-"));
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

async function temporaryStorage(t) {
  const created = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-12b2-"));
  const root = await fs.realpath(created);
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

function candidate(markdown) {
  return createPageCandidate({
    projectId: "project-1",
    pageId: "page-1",
    targetRelativePath: "pages/one/index.md",
    markdown,
  });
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
    publishExclusive: overrides.publishExclusive || native.publishExclusive.bind(native),
    exchangeEntries: overrides.exchangeEntries || native.exchangeEntries.bind(native),
  };
}

function createCommitter(root, options = {}) {
  const native = nativeSafeFilesystem(root);
  const safeFilesystem = wrappedSafeFilesystem(native, options.safeFilesystem || {});
  return {
    native,
    committer: new SafeSinglePageCommitter({
      safeFilesystemFactory: async () => safeFilesystem,
      ...(options.checkpoint ? { checkpoint: options.checkpoint } : {}),
      ...(options.manifestCheckpoint ? { manifestCheckpoint: options.manifestCheckpoint } : {}),
    }),
  };
}

async function readManifest(root) {
  return JSON.parse(await fs.readFile(path.join(root, ".docnest", "manifest.json"), "utf8"));
}

function manifestEntry(manifest) {
  return manifest.pages.find((entry) => entry.pageId === "page-1");
}

function pagePath(root) {
  return path.join(root, "pages", "one", "index.md");
}

function quarantinePath(root, transactionId) {
  return path.join(root, ".docnest", "quarantine", `${transactionId}-page.md`);
}

function unknownError() {
  return Object.assign(new Error("synthetic unknown mutation outcome"), {
    mutationState: "unknown",
    durability: "unknown",
  });
}

test("12B2 missing SafeFilesystem fails before first-create filesystem mutation", async (t) => {
  const root = await temporaryStorage(t);
  const proposed = candidate("# Must not be written\n");
  let bypassCalled = false;
  const committer = new SafePageCommitter({
    allowLegacyUnsafeSinglePageCommitForTests: true,
    safeSinglePageCommitter: {
      async commit() {
        bypassCalled = true;
      },
    },
  });
  const before = await fs.readdir(root);

  await assert.rejects(
    committer.commit({ storageRoot: root, candidate: proposed }),
    (error) => error.code === "SAFE_FILESYSTEM_REQUIRED",
  );

  assert.equal(bypassCalled, false);
  assert.deepEqual(await fs.readdir(root), before);
});

test("12B2 missing SafeFilesystem cannot alter an existing target or metadata", async (t) => {
  const root = await temporaryStorage(t);
  const target = pagePath(root);
  const metadata = path.join(root, ".docnest", "sentinel.json");
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.mkdir(path.dirname(metadata), { recursive: true });
  await fs.writeFile(target, "user-owned target bytes\n", "utf8");
  await fs.writeFile(metadata, "user-owned metadata bytes\n", "utf8");
  const beforeTarget = await fs.readFile(target);
  const beforeMetadata = await fs.readFile(metadata);
  const beforeRootNames = await fs.readdir(root);
  const beforePageNames = await fs.readdir(path.dirname(target));
  const beforeMetadataNames = await fs.readdir(path.dirname(metadata));

  await assert.rejects(
    new SafePageCommitter().commit({
      storageRoot: root,
      candidate: candidate("# Replacement must not be written\n"),
    }),
    (error) => error.code === "SAFE_FILESYSTEM_REQUIRED",
  );

  assert.deepEqual(await fs.readFile(target), beforeTarget);
  assert.deepEqual(await fs.readFile(metadata), beforeMetadata);
  assert.deepEqual(await fs.readdir(root), beforeRootNames);
  assert.deepEqual(await fs.readdir(path.dirname(target)), beforePageNames);
  assert.deepEqual(await fs.readdir(path.dirname(metadata)), beforeMetadataNames);
});

test("12B2 first creation publishes exclusively and advances manifest after proof", async (t) => {
  const root = await temporaryStorage(t);
  const proposed = candidate("# First\n");
  const native = nativeSafeFilesystem(root);
  const committer = new SafePageCommitter({
    safeFilesystemFactory: async () => wrappedSafeFilesystem(native),
  });

  const result = await committer.commit({ storageRoot: root, candidate: proposed });

  assert.equal(result.status, "committed");
  assert.equal(await fs.readFile(pagePath(root), "utf8"), proposed.markdown);
  assert.equal(manifestEntry(await readManifest(root)).generatedHash, proposed.generatedHash);
  await assert.rejects(fs.access(quarantinePath(root, result.transactionId)));
});

test("12B2 concurrent first creation is never overwritten", async (t) => {
  const root = await temporaryStorage(t);
  const proposed = candidate("# Generated\n");
  const concurrent = "# Concurrent local file\n";
  let pagePublicationCalls = 0;
  const native = nativeSafeFilesystem(root);
  const committer = new SafeSinglePageCommitter({
    safeFilesystemFactory: async () => wrappedSafeFilesystem(native, {
      async publishExclusive(source, destination) {
        if (destination !== "pages/one/index.md") {
          return native.publishExclusive(source, destination);
        }
        pagePublicationCalls += 1;
        await fs.writeFile(pagePath(root), concurrent, { encoding: "utf8", mode: 0o600 });
        return native.publishExclusive(source, destination);
      },
    }),
  });

  const result = await committer.commit({ storageRoot: root, candidate: proposed });

  assert.equal(result.status, "conflict");
  assert.equal(result.reason, "page_mutation_not_applied");
  assert.equal(pagePublicationCalls, 1);
  assert.equal(await fs.readFile(pagePath(root), "utf8"), concurrent);
  assert.equal(await fs.readFile(quarantinePath(root, result.transactionId), "utf8"), proposed.markdown);
  await assert.rejects(fs.access(path.join(root, ".docnest", "manifest.json")));
});

test("12B2 replacement atomically exchanges and retains the prior object", async (t) => {
  const root = await temporaryStorage(t);
  const first = candidate("# First\n");
  const second = candidate("# Second\n");
  const { committer } = createCommitter(root);
  await committer.commit({ storageRoot: root, candidate: first });

  const result = await committer.commit({ storageRoot: root, candidate: second });

  assert.equal(result.status, "committed");
  assert.equal(await fs.readFile(pagePath(root), "utf8"), second.markdown);
  assert.equal(await fs.readFile(quarantinePath(root, result.transactionId), "utf8"), first.markdown);
  assert.equal(manifestEntry(await readManifest(root)).generatedHash, second.generatedHash);
});

test("12B2 edit in the final exchange window is captured and old manifest stays authoritative", async (t) => {
  const root = await temporaryStorage(t);
  const first = candidate("# First\n");
  const second = candidate("# Second\n");
  const initial = createCommitter(root);
  await initial.committer.commit({ storageRoot: root, candidate: first });
  const localEdit = "# Final-window user edit\n";
  let exchangeCalls = 0;
  const native = nativeSafeFilesystem(root);
  const committer = new SafeSinglePageCommitter({
    safeFilesystemFactory: async () => wrappedSafeFilesystem(native, {
      async exchangeEntries(source, destination) {
        exchangeCalls += 1;
        await fs.writeFile(pagePath(root), localEdit, "utf8");
        return native.exchangeEntries(source, destination);
      },
    }),
  });

  const result = await committer.commit({ storageRoot: root, candidate: second });

  assert.equal(result.status, "conflict");
  assert.equal(result.reason, "ambiguous_page_mutation");
  assert.equal(exchangeCalls, 1);
  assert.equal(await fs.readFile(pagePath(root), "utf8"), second.markdown);
  assert.equal(await fs.readFile(quarantinePath(root, result.transactionId), "utf8"), localEdit);
  assert.equal(manifestEntry(await readManifest(root)).generatedHash, first.generatedHash);
  const recovery = await committer.recover({ storageRoot: root });
  assert.ok(recovery.some((item) => item.status === "unresolved"));
  assert.equal(exchangeCalls, 1);
  assert.equal(manifestEntry(await readManifest(root)).generatedHash, first.generatedHash);
});

test("12B2 same bytes in a different filesystem object block replacement", async (t) => {
  const root = await temporaryStorage(t);
  const first = candidate("# First\n");
  const second = candidate("# Second\n");
  const initial = createCommitter(root);
  await initial.committer.commit({ storageRoot: root, candidate: first });
  const displaced = path.join(root, ".docnest", "external-original-page.md");
  let exchangeCalls = 0;
  const native = nativeSafeFilesystem(root);
  const committer = new SafeSinglePageCommitter({
    safeFilesystemFactory: async () => wrappedSafeFilesystem(native, {
      async exchangeEntries(source, destination) {
        if (destination !== "pages/one/index.md") {
          return native.exchangeEntries(source, destination);
        }
        exchangeCalls += 1;
        await fs.rename(pagePath(root), displaced);
        await fs.writeFile(pagePath(root), first.markdown, { encoding: "utf8", mode: 0o600 });
        return native.exchangeEntries(source, destination);
      },
    }),
  });

  const result = await committer.commit({ storageRoot: root, candidate: second });

  assert.equal(result.status, "conflict");
  assert.equal(result.reason, "ambiguous_page_mutation");
  assert.equal(exchangeCalls, 1);
  assert.equal(await fs.readFile(pagePath(root), "utf8"), second.markdown);
  assert.equal(await fs.readFile(displaced, "utf8"), first.markdown);
  assert.equal(await fs.readFile(quarantinePath(root, result.transactionId), "utf8"), first.markdown);
  assert.equal(manifestEntry(await readManifest(root)).generatedHash, first.generatedHash);
});

test("12B2 UNKNOWN before mutation reconciles not-applied without retry", async (t) => {
  const root = await temporaryStorage(t);
  const first = candidate("# First\n");
  const second = candidate("# Second\n");
  await createCommitter(root).committer.commit({ storageRoot: root, candidate: first });
  let exchangeCalls = 0;
  const native = nativeSafeFilesystem(root);
  const committer = new SafeSinglePageCommitter({
    safeFilesystemFactory: async () => wrappedSafeFilesystem(native, {
      async exchangeEntries() {
        exchangeCalls += 1;
        throw unknownError();
      },
    }),
  });

  const result = await committer.commit({ storageRoot: root, candidate: second });

  assert.equal(result.status, "conflict");
  assert.equal(result.reason, "page_mutation_not_applied");
  assert.equal(exchangeCalls, 1);
  assert.equal(await fs.readFile(pagePath(root), "utf8"), first.markdown);
  assert.equal(await fs.readFile(quarantinePath(root, result.transactionId), "utf8"), second.markdown);
  assert.equal(manifestEntry(await readManifest(root)).generatedHash, first.generatedHash);
  const recovery = await committer.recover({ storageRoot: root });
  assert.ok(recovery.some((item) => item.status === "not_applied"));
  assert.equal(exchangeCalls, 1);
});

test("12B2 UNKNOWN after mutation reconciles forward without retry", async (t) => {
  const root = await temporaryStorage(t);
  const first = candidate("# First\n");
  const second = candidate("# Second\n");
  await createCommitter(root).committer.commit({ storageRoot: root, candidate: first });
  let exchangeCalls = 0;
  const native = nativeSafeFilesystem(root);
  const committer = new SafeSinglePageCommitter({
    safeFilesystemFactory: async () => wrappedSafeFilesystem(native, {
      async exchangeEntries(source, destination) {
        if (destination !== "pages/one/index.md") {
          return native.exchangeEntries(source, destination);
        }
        exchangeCalls += 1;
        await native.exchangeEntries(source, destination);
        throw unknownError();
      },
    }),
  });

  const result = await committer.commit({ storageRoot: root, candidate: second });

  assert.equal(result.status, "committed");
  assert.equal(result.reconciled, true);
  assert.equal(exchangeCalls, 1);
  assert.equal(await fs.readFile(pagePath(root), "utf8"), second.markdown);
  assert.equal(await fs.readFile(quarantinePath(root, result.transactionId), "utf8"), first.markdown);
  assert.equal(manifestEntry(await readManifest(root)).generatedHash, second.generatedHash);
  const recovery = await committer.recover({ storageRoot: root });
  assert.ok(recovery.some((item) => item.status === "complete"));
  assert.equal(exchangeCalls, 1);
});

test("12B2 restart reconciles an applied page before advancing manifest", async (t) => {
  const root = await temporaryStorage(t);
  const first = candidate("# First\n");
  const second = candidate("# Second\n");
  await createCommitter(root).committer.commit({ storageRoot: root, candidate: first });
  let stopped = false;
  const interrupted = createCommitter(root, {
    checkpoint: async (name) => {
      if (!stopped && name === "after_page_mutation") {
        stopped = true;
        throw new Error("synthetic process stop");
      }
    },
  }).committer;

  await assert.rejects(
    interrupted.commit({ storageRoot: root, candidate: second }),
    /synthetic process stop/,
  );
  assert.equal(await fs.readFile(pagePath(root), "utf8"), second.markdown);
  assert.equal(manifestEntry(await readManifest(root)).generatedHash, first.generatedHash);

  const recoveryNative = nativeSafeFilesystem(root);
  const recovered = await new SafePageCommitter({
    safeFilesystemFactory: async () => wrappedSafeFilesystem(recoveryNative),
  }).recover(root);

  assert.equal(recovered.status, "recovered");
  assert.equal(manifestEntry(await readManifest(root)).generatedHash, second.generatedHash);
});

test("12B2 restart completes an interrupted 12B1 manifest publication", async (t) => {
  const root = await temporaryStorage(t);
  const first = candidate("# First\n");
  const second = candidate("# Second\n");
  await createCommitter(root).committer.commit({ storageRoot: root, candidate: first });
  let stopped = false;
  const interrupted = createCommitter(root, {
    manifestCheckpoint: async (name) => {
      if (!stopped && name === "after_manifest_mutation") {
        stopped = true;
        throw new Error("synthetic manifest publication stop");
      }
    },
  }).committer;

  await assert.rejects(
    interrupted.commit({ storageRoot: root, candidate: second }),
    /synthetic manifest publication stop/,
  );
  assert.equal(await fs.readFile(pagePath(root), "utf8"), second.markdown);

  const recoveryNative = nativeSafeFilesystem(root);
  const recovered = await new SafePageCommitter({
    safeFilesystemFactory: async () => wrappedSafeFilesystem(recoveryNative),
  }).recover(root);

  assert.equal(recovered.status, "recovered");
  assert.equal(manifestEntry(await readManifest(root)).generatedHash, second.generatedHash);
});

test("12B2 never deletes quarantine and preserves every byte-bearing object", async (t) => {
  const root = await temporaryStorage(t);
  const first = candidate("first-owned-bytes\n");
  const second = candidate("second-candidate-bytes\n");
  await createCommitter(root).committer.commit({ storageRoot: root, candidate: first });
  const edit = "intervening-user-bytes\n";
  const native = nativeSafeFilesystem(root);
  const committer = new SafeSinglePageCommitter({
    safeFilesystemFactory: async () => wrappedSafeFilesystem(native, {
      async exchangeEntries(source, destination) {
        await fs.writeFile(pagePath(root), edit, "utf8");
        return native.exchangeEntries(source, destination);
      },
    }),
  });

  const result = await committer.commit({ storageRoot: root, candidate: second });

  assert.equal(result.status, "conflict");
  assert.deepEqual(new Set([
    await fs.readFile(pagePath(root), "utf8"),
    await fs.readFile(quarantinePath(root, result.transactionId), "utf8"),
  ]), new Set([second.markdown, edit]));
  assert.equal(manifestEntry(await readManifest(root)).generatedHash, first.generatedHash);
  const source = await fs.readFile(
    path.resolve(__dirname, "../../packages/storage/src/safe-single-page-commit.cjs"),
    "utf8",
  );
  assert.doesNotMatch(source, /\b(?:unlink|rename|copyFile)\s*\(|\.rm\s*\(/);
});

test("12B2 uses the exact 12A1 canonical target path contract", async (t) => {
  const root = await temporaryStorage(t);
  const { committer } = createCommitter(root);
  for (const targetRelativePath of [
    "pages//index.md",
    "pages/./index.md",
    "pages/../index.md",
    "pages\\index.md",
    "pages/e\u0301.md",
    ".docnest/page.md",
  ]) {
    const proposed = createPageCandidate({
      projectId: "project-1",
      pageId: "page-1",
      targetRelativePath,
      markdown: "invalid path must not mutate\n",
    });
    await assert.rejects(
      committer.commit({ storageRoot: root, candidate: proposed }),
      (error) => error.code === "UNSAFE_PATH",
    );
  }
});
