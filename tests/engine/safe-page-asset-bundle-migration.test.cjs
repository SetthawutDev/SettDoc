/*
 * Purpose: Checks safe page asset bundle migration behavior with isolated fixtures and controlled external boundaries.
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

const { planPageAssets } = require("../../packages/sync-core/src/asset-planner.cjs");
const { createAssetCandidate } = require("../../packages/sync-core/src/asset-candidate.cjs");
const { convertPageToCandidate } = require("../../packages/sync-core/src/markdown-converter.cjs");
const {
  MAX_SAFE_FILESYSTEM_OUTPUT_BYTES,
  createSafeFilesystemCommandExecutor,
} = require("../../packages/platform-macos/src/safe-filesystem-command-executor.cjs");
const {
  MacOSSafeFilesystem,
} = require("../../packages/platform-macos/src/safe-filesystem.cjs");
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
  buildDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-12b3-native-build-"));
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
  const created = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-12b3-"));
  const root = await fs.realpath(created);
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

function assetBlock(id, name) {
  return {
    id,
    type: "image",
    assetReference: { referenceId: `reference-${id}`, name },
    caption: [{ text: name }],
  };
}

function makeBundle(options = {}) {
  const blocks = [assetBlock("diagram", "diagram.png"), assetBlock("photo", "photo.jpg")];
  const page = {
    pageId: "page-1",
    title: options.title || "Architecture",
    blocks,
  };
  const targetRelativePath = "Architecture/index.md";
  const assetPlan = planPageAssets({ page, pageRelativeMarkdownPath: targetRelativePath });
  const candidate = convertPageToCandidate({
    projectId: "project-1",
    targetRelativePath,
    page,
    referenceContext: { assetTargets: assetPlan.assetTargets },
  });
  const assetCandidates = assetPlan.assets.map((asset) => createAssetCandidate({
    referenceId: asset.referenceId,
    sourceBlockId: asset.sourceBlockId,
    targetRelativePath: asset.targetRelativePath,
    bytes: Buffer.from(
      options.bytes?.[asset.referenceId] || `${options.version || "v1"}:${asset.referenceId}`,
    ),
  }));
  return { candidate, assetPlan, assetCandidates };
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
    committer: new SafePageCommitter({
      safeFilesystemFactory: async () => safeFilesystem,
      ...(options.checkpoint ? { safeCommitCheckpoint: options.checkpoint } : {}),
      ...(options.manifestCheckpoint ? { manifestCheckpoint: options.manifestCheckpoint } : {}),
    }),
  };
}

async function commitBundle(committer, root, bundle) {
  return committer.commitBundle({ storageRoot: root, ...bundle });
}

async function readManifest(root) {
  return JSON.parse(await fs.readFile(path.join(root, ".docnest", "manifest.json"), "utf8"));
}

function manifestEntry(manifest) {
  return manifest.pages.find((entry) => entry.projectId === "project-1" && entry.pageId === "page-1");
}

async function assertBundleActive(root, bundle) {
  assert.equal(
    await fs.readFile(path.join(root, bundle.candidate.targetRelativePath), "utf8"),
    bundle.candidate.markdown,
  );
  for (const candidate of bundle.assetCandidates) {
    assert.deepEqual(
      await fs.readFile(path.join(root, candidate.targetRelativePath)),
      candidate.bytes,
    );
  }
  assert.equal(manifestEntry(await readManifest(root)).generatedHash, bundle.candidate.generatedHash);
}

function unknownError() {
  return Object.assign(new Error("synthetic unknown bundle mutation outcome"), {
    mutationState: "unknown",
    durability: "unknown",
  });
}

test("12B3 missing SafeFilesystem causes zero bundle mutation", async (t) => {
  const root = await temporaryStorage(t);
  const bundle = makeBundle();
  const sentinel = path.join(root, "user-sentinel.txt");
  await fs.writeFile(sentinel, "preserve sentinel bytes", "utf8");
  const before = await fs.readdir(root);
  const beforeBytes = await fs.readFile(sentinel);

  await assert.rejects(
    commitBundle(new SafePageCommitter(), root, bundle),
    (error) => error.code === "SAFE_FILESYSTEM_REQUIRED",
  );

  assert.deepEqual(await fs.readdir(root), before);
  assert.deepEqual(await fs.readFile(sentinel), beforeBytes);
});

test("12B3 publishes new assets before Markdown and then advances manifest", async (t) => {
  const root = await temporaryStorage(t);
  const bundle = makeBundle();
  const native = nativeSafeFilesystem(root);
  const publications = [];
  const committer = new SafePageCommitter({
    safeFilesystemFactory: async () => wrappedSafeFilesystem(native, {
      async publishExclusive(source, destination) {
        if (!destination.startsWith(".docnest/")) publications.push(destination);
        return native.publishExclusive(source, destination);
      },
    }),
  });

  const result = await commitBundle(committer, root, bundle);

  assert.equal(result.status, "committed");
  assert.deepEqual(publications, [
    ...bundle.assetPlan.assets.map((asset) => asset.targetRelativePath),
    bundle.candidate.targetRelativePath,
  ]);
  await assertBundleActive(root, bundle);
});

test("12B3 replacement exchanges every changed entry and retains displaced bytes", async (t) => {
  const root = await temporaryStorage(t);
  const first = makeBundle();
  const second = makeBundle({ title: "Architecture v2", version: "v2" });
  const { committer } = createCommitter(root);
  await commitBundle(committer, root, first);

  const result = await commitBundle(committer, root, second);

  assert.equal(result.status, "committed");
  await assertBundleActive(root, second);
  const quarantine = path.join(root, ".docnest", "quarantine");
  assert.deepEqual(
    await fs.readFile(path.join(quarantine, `${result.transactionId}-0000-asset.bin`)),
    first.assetCandidates[0].bytes,
  );
  assert.deepEqual(
    await fs.readFile(path.join(quarantine, `${result.transactionId}-0001-asset.bin`)),
    first.assetCandidates[1].bytes,
  );
  assert.equal(
    await fs.readFile(path.join(quarantine, `${result.transactionId}-0002-page.md`), "utf8"),
    first.candidate.markdown,
  );
});

test("12B3 concurrent asset collision is preserved and blocks all publication", async (t) => {
  const root = await temporaryStorage(t);
  const bundle = makeBundle();
  const collisionPath = path.join(root, bundle.assetPlan.assets[0].targetRelativePath);
  await fs.mkdir(path.dirname(collisionPath), { recursive: true });
  await fs.writeFile(collisionPath, "external asset bytes", "utf8");
  const { committer } = createCommitter(root);

  const result = await commitBundle(committer, root, bundle);

  assert.equal(result.status, "conflict");
  assert.equal(result.reason, "unmanaged_target_collision");
  assert.equal(await fs.readFile(collisionPath, "utf8"), "external asset bytes");
  await assert.rejects(fs.access(path.join(root, bundle.candidate.targetRelativePath)));
  await assert.rejects(fs.access(path.join(root, ".docnest", "manifest.json")));
});

test("12B3 final-window asset edit is captured and old manifest remains authoritative", async (t) => {
  const root = await temporaryStorage(t);
  const first = makeBundle();
  const second = makeBundle({ title: "Architecture v2", version: "v2" });
  await commitBundle(createCommitter(root).committer, root, first);
  const editedPath = second.assetPlan.assets[0].targetRelativePath;
  const edit = Buffer.from("concurrent local asset edit");
  const native = nativeSafeFilesystem(root);
  let assetCalls = 0;
  const committer = new SafePageCommitter({
    safeFilesystemFactory: async () => wrappedSafeFilesystem(native, {
      async exchangeEntries(source, destination) {
        if (destination !== editedPath) return native.exchangeEntries(source, destination);
        assetCalls += 1;
        await fs.writeFile(path.join(root, destination), edit);
        return native.exchangeEntries(source, destination);
      },
    }),
  });

  const result = await commitBundle(committer, root, second);

  assert.equal(result.status, "conflict");
  assert.equal(result.reason, "ambiguous_bundle_mutation");
  assert.equal(assetCalls, 1);
  assert.deepEqual(
    await fs.readFile(path.join(root, ".docnest", "quarantine", `${result.transactionId}-0000-asset.bin`)),
    edit,
  );
  assert.equal(manifestEntry(await readManifest(root)).generatedHash, first.candidate.generatedHash);
});

test("12B3 Markdown intervention is quarantined after assets without advancing authority", async (t) => {
  const root = await temporaryStorage(t);
  const first = makeBundle();
  const second = makeBundle({ title: "Architecture v2", version: "v2" });
  await commitBundle(createCommitter(root).committer, root, first);
  const edit = "concurrent Markdown edit\n";
  const pageTarget = second.candidate.targetRelativePath;
  const native = nativeSafeFilesystem(root);
  const committer = new SafePageCommitter({
    safeFilesystemFactory: async () => wrappedSafeFilesystem(native, {
      async exchangeEntries(source, destination) {
        if (destination !== pageTarget) return native.exchangeEntries(source, destination);
        await fs.writeFile(path.join(root, destination), edit, "utf8");
        return native.exchangeEntries(source, destination);
      },
    }),
  });

  const result = await commitBundle(committer, root, second);

  assert.equal(result.status, "conflict");
  assert.equal(result.reason, "ambiguous_bundle_mutation");
  assert.equal(
    await fs.readFile(path.join(root, ".docnest", "quarantine", `${result.transactionId}-0002-page.md`), "utf8"),
    edit,
  );
  assert.equal(manifestEntry(await readManifest(root)).generatedHash, first.candidate.generatedHash);
  assert.deepEqual(await fs.readFile(path.join(root, second.assetPlan.assets[0].targetRelativePath)),
    second.assetCandidates[0].bytes);
});

test("12B3 partial conflict preserves every prior, external, and candidate byte sequence", async (t) => {
  const root = await temporaryStorage(t);
  const first = makeBundle();
  const second = makeBundle({ title: "Architecture v2", version: "v2" });
  await commitBundle(createCommitter(root).committer, root, first);
  const secondAssetTarget = second.assetPlan.assets[1].targetRelativePath;
  const externallyPreservedPrior = path.join(root, ".docnest", "external-prior-photo.bin");
  const userEdit = Buffer.from("external photo edit bytes");
  const native = nativeSafeFilesystem(root);
  const committer = new SafePageCommitter({
    safeFilesystemFactory: async () => wrappedSafeFilesystem(native, {
      async exchangeEntries(source, destination) {
        if (destination !== secondAssetTarget) return native.exchangeEntries(source, destination);
        await fs.rename(path.join(root, destination), externallyPreservedPrior);
        await fs.writeFile(path.join(root, destination), userEdit);
        return native.exchangeEntries(source, destination);
      },
    }),
  });

  const result = await commitBundle(committer, root, second);
  const quarantine = path.join(root, ".docnest", "quarantine");

  assert.equal(result.status, "conflict");
  assert.deepEqual(
    await fs.readFile(path.join(quarantine, `${result.transactionId}-0000-asset.bin`)),
    first.assetCandidates[0].bytes,
  );
  assert.deepEqual(
    await fs.readFile(path.join(quarantine, `${result.transactionId}-0001-asset.bin`)),
    userEdit,
  );
  assert.deepEqual(await fs.readFile(externallyPreservedPrior), first.assetCandidates[1].bytes);
  assert.equal(
    await fs.readFile(path.join(root, first.candidate.targetRelativePath), "utf8"),
    first.candidate.markdown,
  );
  assert.equal(
    await fs.readFile(path.join(quarantine, `${result.transactionId}-0002-page.md`), "utf8"),
    second.candidate.markdown,
  );
  assert.equal(manifestEntry(await readManifest(root)).generatedHash, first.candidate.generatedHash);
});

test("12B3 UNKNOWN asset and Markdown activations reconcile without retry", async (t) => {
  const root = await temporaryStorage(t);
  const bundle = makeBundle();
  const assetTarget = bundle.assetPlan.assets[0].targetRelativePath;
  const pageTarget = bundle.candidate.targetRelativePath;
  const native = nativeSafeFilesystem(root);
  const calls = new Map();
  const committer = new SafePageCommitter({
    safeFilesystemFactory: async () => wrappedSafeFilesystem(native, {
      async publishExclusive(source, destination) {
        if (destination !== assetTarget && destination !== pageTarget) {
          return native.publishExclusive(source, destination);
        }
        calls.set(destination, (calls.get(destination) || 0) + 1);
        await native.publishExclusive(source, destination);
        throw unknownError();
      },
    }),
  });

  const result = await commitBundle(committer, root, bundle);

  assert.equal(result.status, "committed");
  assert.equal(calls.get(assetTarget), 1);
  assert.equal(calls.get(pageTarget), 1);
  await assertBundleActive(root, bundle);
});

test("12B3 restart resumes each proven partial-bundle boundary", async (t) => {
  const cases = [
    {
      name: "before first asset",
      stop(name, context) {
        return name === "before_bundle_participant_intent" && context.participantIndex === 0;
      },
    },
    {
      name: "between assets",
      stop(name, context) {
        return name === "after_bundle_participant" && context.participantIndex === 0;
      },
    },
    {
      name: "after assets before Markdown",
      stop(name, context) {
        return name === "after_bundle_participant" && context.participantIndex === 1;
      },
    },
    {
      name: "after Markdown before manifest",
      stop(name, context) {
        return name === "after_bundle_participant" && context.kind === "page";
      },
    },
  ];
  for (const recoveryCase of cases) {
    await t.test(recoveryCase.name, async (subtest) => {
      const root = await temporaryStorage(subtest);
      const bundle = makeBundle();
      let stopped = false;
      const interrupted = createCommitter(root, {
        checkpoint: async (name, context) => {
          if (!stopped && recoveryCase.stop(name, context)) {
            stopped = true;
            throw new Error(`synthetic stop: ${recoveryCase.name}`);
          }
        },
      }).committer;
      await assert.rejects(
        commitBundle(interrupted, root, bundle),
        /synthetic stop/,
      );

      const recovered = await createCommitter(root).committer.recover(root);

      assert.equal(recovered.status, "recovered");
      await assertBundleActive(root, bundle);
    });
  }
});

test("12B3 restart reconciles an UNKNOWN participant outcome without retry", async (t) => {
  const root = await temporaryStorage(t);
  const bundle = makeBundle();
  const assetTarget = bundle.assetPlan.assets[0].targetRelativePath;
  const native = nativeSafeFilesystem(root);
  let assetCalls = 0;
  let stopped = false;
  const interrupted = new SafePageCommitter({
    safeFilesystemFactory: async () => wrappedSafeFilesystem(native, {
      async publishExclusive(source, destination) {
        if (destination !== assetTarget) return native.publishExclusive(source, destination);
        assetCalls += 1;
        await native.publishExclusive(source, destination);
        throw unknownError();
      },
    }),
    safeCommitCheckpoint: async (name, context) => {
      if (!stopped
        && name === "after_bundle_participant_mutation"
        && context.participantIndex === 0) {
        stopped = true;
        throw new Error("synthetic stop during UNKNOWN reconciliation");
      }
    },
  });
  await assert.rejects(
    commitBundle(interrupted, root, bundle),
    /synthetic stop during UNKNOWN/,
  );

  const recovered = await createCommitter(root).committer.recover(root);

  assert.equal(recovered.status, "recovered");
  assert.equal(assetCalls, 1);
  await assertBundleActive(root, bundle);
});

test("12B3 production transaction path never deletes quarantine", async () => {
  const source = await fs.readFile(
    path.resolve(__dirname, "../../packages/storage/src/safe-single-page-commit.cjs"),
    "utf8",
  );
  assert.doesNotMatch(source, /\b(?:unlink|rename|copyFile)\s*\(|\.rm\s*\(/);
});
