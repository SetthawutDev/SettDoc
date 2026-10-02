const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const { planPageAssets } = require("../../code/packages/sync-core/src/asset-planner.cjs");
const { createAssetCandidate } = require("../../code/packages/sync-core/src/asset-candidate.cjs");
const { convertPageToCandidate } = require("../../code/packages/sync-core/src/markdown-converter.cjs");
const {
  SafePageCommitter,
  createLegacyUnsafePageAssetBundleCommitterForTests,
} = require("../../code/packages/storage/src/safe-page-commit.cjs");

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

async function temporaryStorage(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-page-asset-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

function assetBlock(type, id, name, label = name) {
  return {
    id,
    type,
    assetReference: { referenceId: `reference-${id}`, name },
    caption: label ? [{ text: label }] : [],
  };
}

function makeBundle(options = {}) {
  const blocks = options.blocks || [assetBlock("image", "diagram", "diagram.png", "Diagram")];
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
  const include = options.includeReferences === undefined
    ? new Set(assetPlan.assets.map((asset) => asset.referenceId))
    : new Set(options.includeReferences);
  const assetCandidates = assetPlan.assets
    .filter((asset) => include.has(asset.referenceId))
    .map((asset) => createAssetCandidate({
      referenceId: asset.referenceId,
      sourceBlockId: asset.sourceBlockId,
      targetRelativePath: asset.targetRelativePath,
      bytes: Buffer.from(options.bytes?.[asset.referenceId] || `bytes:${asset.referenceId}`),
    }));
  return { candidate, assetPlan, assetCandidates };
}

async function commitBundle(
  root,
  bundle,
  committer = createLegacyUnsafePageAssetBundleCommitterForTests(),
) {
  return committer.commitBundle({ storageRoot: root, ...bundle });
}

async function readManifest(root) {
  return JSON.parse(await fs.readFile(path.join(root, ".docnest", "manifest.json"), "utf8"));
}

function manifestEntry(manifest) {
  return manifest.pages.find((entry) => entry.projectId === "project-1" && entry.pageId === "page-1");
}

async function readBundleState(root, bundle) {
  const markdown = await fs.readFile(path.join(root, bundle.candidate.targetRelativePath), "utf8");
  const assets = Object.create(null);
  for (const asset of bundle.assetPlan.assets) {
    assets[asset.referenceId] = await fs.readFile(path.join(root, asset.targetRelativePath));
  }
  return { markdown, assets, manifest: await readManifest(root) };
}

test("first page and asset commit succeeds", async (t) => {
  const root = await temporaryStorage(t);
  const bundle = makeBundle();
  const result = await commitBundle(root, bundle);
  const state = await readBundleState(root, bundle);
  const entry = manifestEntry(state.manifest);

  assert.equal(result.status, "committed");
  assert.equal(state.markdown, bundle.candidate.markdown);
  assert.deepEqual(state.assets["reference-diagram"], Buffer.from("bytes:reference-diagram"));
  assert.equal(entry.assets[0].required, true);
});

test("page and multiple assets commit succeeds", async (t) => {
  const root = await temporaryStorage(t);
  const bundle = makeBundle({
    blocks: [
      assetBlock("image", "diagram", "diagram.png"),
      assetBlock("file", "spec", "specification.pdf"),
    ],
  });

  const result = await commitBundle(root, bundle);
  const entry = manifestEntry(await readManifest(root));
  assert.equal(result.status, "committed");
  assert.equal(entry.assets.filter((asset) => asset.required).length, 2);
  for (const asset of bundle.assetPlan.assets) await fs.access(path.join(root, asset.targetRelativePath));
});

test("an unchanged committed asset is reused without rewriting", async (t) => {
  const root = await temporaryStorage(t);
  const first = makeBundle();
  await commitBundle(root, first);
  const second = makeBundle({ title: "Architecture v2", includeReferences: [] });
  const assetTarget = path.join(await fs.realpath(root), first.assetPlan.assets[0].targetRelativePath);
  let assetActivations = 0;
  const recordingFs = {
    ...fs,
    async rename(source, destination) {
      if (destination === assetTarget) assetActivations += 1;
      return fs.rename(source, destination);
    },
  };

  await commitBundle(
    root,
    second,
    createLegacyUnsafePageAssetBundleCommitterForTests({ fileSystem: recordingFs }),
  );
  assert.equal(assetActivations, 0);
  assert.deepEqual(await fs.readFile(assetTarget), Buffer.from("bytes:reference-diagram"));
});

test("required new assets are active before new Markdown", async (t) => {
  const root = await temporaryStorage(t);
  const bundle = makeBundle();
  const resolvedRoot = await fs.realpath(root);
  const markdownTarget = path.join(resolvedRoot, bundle.candidate.targetRelativePath);
  const assetTarget = path.join(resolvedRoot, bundle.assetPlan.assets[0].targetRelativePath);
  let assetPresentAtMarkdownActivation = false;
  const observingFs = {
    ...fs,
    async rename(source, destination) {
      if (destination === markdownTarget) {
        assetPresentAtMarkdownActivation = (await fs.readFile(assetTarget, "utf8"))
          === "bytes:reference-diagram";
      }
      return fs.rename(source, destination);
    },
  };

  await commitBundle(
    root,
    bundle,
    createLegacyUnsafePageAssetBundleCommitterForTests({ fileSystem: observingFs }),
  );
  assert.equal(assetPresentAtMarkdownActivation, true);
});

test("a local Markdown edit blocks the whole bundle", async (t) => {
  const root = await temporaryStorage(t);
  const first = makeBundle();
  await commitBundle(root, first);
  await fs.writeFile(path.join(root, first.candidate.targetRelativePath), "# Local edit\n");
  const second = makeBundle({
    title: "Replacement",
    bytes: { "reference-diagram": "replacement asset" },
  });

  const result = await commitBundle(root, second);
  assert.equal(result.status, "conflict");
  assert.equal(result.fileKind, "page");
  assert.deepEqual(
    await fs.readFile(path.join(root, first.assetPlan.assets[0].targetRelativePath)),
    Buffer.from("bytes:reference-diagram"),
  );
});

test("a local managed-asset edit blocks replacement", async (t) => {
  const root = await temporaryStorage(t);
  const first = makeBundle();
  await commitBundle(root, first);
  const assetPath = path.join(root, first.assetPlan.assets[0].targetRelativePath);
  await fs.writeFile(assetPath, "local asset edit");
  const second = makeBundle({
    title: "Replacement",
    bytes: { "reference-diagram": "replacement asset" },
  });

  const result = await commitBundle(root, second);
  assert.equal(result.status, "conflict");
  assert.equal(result.fileKind, "asset");
  assert.equal(await fs.readFile(assetPath, "utf8"), "local asset edit");
  assert.equal(manifestEntry(await readManifest(root)).generatedHash, first.candidate.generatedHash);
});

test("an unmanaged asset target collision blocks first commit", async (t) => {
  const root = await temporaryStorage(t);
  const bundle = makeBundle();
  const assetPath = path.join(root, bundle.assetPlan.assets[0].targetRelativePath);
  await fs.mkdir(path.dirname(assetPath), { recursive: true });
  await fs.writeFile(assetPath, "unmanaged");

  const result = await commitBundle(root, bundle);
  assert.equal(result.status, "conflict");
  assert.equal(result.reason, "unmanaged_target_collision");
  assert.equal(await fs.readFile(assetPath, "utf8"), "unmanaged");
  await assert.rejects(fs.access(path.join(root, bundle.candidate.targetRelativePath)));
});

test("missing or plan-mismatched asset candidates are rejected before activation", async (t) => {
  const root = await temporaryStorage(t);
  const bundle = makeBundle();
  await assert.rejects(
    commitBundle(root, { ...bundle, assetCandidates: [] }),
    (error) => error.code === "MISSING_ASSET_CANDIDATE",
  );
  const source = bundle.assetCandidates[0];
  const mismatched = createAssetCandidate({
    referenceId: source.referenceId,
    sourceBlockId: source.sourceBlockId,
    targetRelativePath: "Architecture/assets/different.png",
    bytes: source.bytes,
  });
  await assert.rejects(
    commitBundle(root, { ...bundle, assetCandidates: [mismatched] }),
    (error) => error.code === "INVALID_ASSET_CANDIDATE",
  );
  await assert.rejects(fs.access(path.join(root, bundle.candidate.targetRelativePath)));
});

test("a managed-asset edit introduced after staging blocks activation", async (t) => {
  const root = await temporaryStorage(t);
  const first = makeBundle();
  await commitBundle(root, first);
  const second = makeBundle({
    title: "Replacement",
    bytes: { "reference-diagram": "replacement asset" },
  });
  const resolvedRoot = await fs.realpath(root);
  const intentPath = path.join(resolvedRoot, ".docnest", "page-commit-intent.json");
  const assetPath = path.join(resolvedRoot, second.assetPlan.assets[0].targetRelativePath);
  let edited = false;
  const editingFs = {
    ...fs,
    async rename(source, destination) {
      const result = await fs.rename(source, destination);
      if (!edited && destination === intentPath) {
        edited = true;
        await fs.writeFile(assetPath, "late local asset edit");
      }
      return result;
    },
  };

  const result = await commitBundle(
    root,
    second,
    createLegacyUnsafePageAssetBundleCommitterForTests({ fileSystem: editingFs }),
  );
  assert.equal(result.status, "conflict");
  assert.equal(await fs.readFile(assetPath, "utf8"), "late local asset edit");
  assert.equal(manifestEntry(await readManifest(root)).generatedHash, first.candidate.generatedHash);
});

test("a staging failure preserves the prior active bundle and manifest", async (t) => {
  const root = await temporaryStorage(t);
  const first = makeBundle();
  await commitBundle(root, first);
  const before = await readBundleState(root, first);
  const second = makeBundle({
    title: "Replacement",
    bytes: { "reference-diagram": "replacement asset" },
  });
  const failingFs = {
    ...fs,
    async open(filePath, ...args) {
      if (String(filePath).includes(".docnest-stage-")) {
        throw Object.assign(new Error("synthetic staging failure"), { code: "EIO" });
      }
      return fs.open(filePath, ...args);
    },
  };

  await assert.rejects(
    commitBundle(
      root,
      second,
      createLegacyUnsafePageAssetBundleCommitterForTests({ fileSystem: failingFs }),
    ),
    /synthetic staging failure/,
  );
  assert.deepEqual(await readBundleState(root, first), before);
});

test("asset activation failure rolls back without losing the prior bundle", async (t) => {
  const root = await temporaryStorage(t);
  const first = makeBundle();
  await commitBundle(root, first);
  const before = await readBundleState(root, first);
  const second = makeBundle({
    title: "Replacement",
    bytes: { "reference-diagram": "replacement asset" },
  });
  const assetTarget = path.join(await fs.realpath(root), second.assetPlan.assets[0].targetRelativePath);
  let failed = false;
  const failingFs = {
    ...fs,
    async rename(source, destination) {
      if (!failed && destination === assetTarget && String(source).includes(".docnest-stage-")) {
        failed = true;
        throw Object.assign(new Error("synthetic asset activation failure"), { code: "EIO" });
      }
      return fs.rename(source, destination);
    },
  };

  await assert.rejects(
    commitBundle(
      root,
      second,
      createLegacyUnsafePageAssetBundleCommitterForTests({ fileSystem: failingFs }),
    ),
    (error) => error.code === "ACTIVATION_FAILED",
  );
  assert.deepEqual(await readBundleState(root, first), before);
});

test("Markdown activation failure rolls back activated assets", async (t) => {
  const root = await temporaryStorage(t);
  const first = makeBundle();
  await commitBundle(root, first);
  const before = await readBundleState(root, first);
  const second = makeBundle({
    title: "Replacement",
    bytes: { "reference-diagram": "replacement asset" },
  });
  const markdownTarget = path.join(await fs.realpath(root), second.candidate.targetRelativePath);
  let failed = false;
  const failingFs = {
    ...fs,
    async rename(source, destination) {
      if (!failed && destination === markdownTarget && String(source).includes(".docnest-stage-")) {
        failed = true;
        throw Object.assign(new Error("synthetic page activation failure"), { code: "EIO" });
      }
      return fs.rename(source, destination);
    },
  };

  await assert.rejects(
    commitBundle(
      root,
      second,
      createLegacyUnsafePageAssetBundleCommitterForTests({ fileSystem: failingFs }),
    ),
    (error) => error.code === "ACTIVATION_FAILED",
  );
  assert.deepEqual(await readBundleState(root, first), before);
});

async function interruptAtManifest(root, bundle) {
  const manifestPath = path.join(await fs.realpath(root), ".docnest", "manifest.json");
  let failed = false;
  const failingFs = {
    ...fs,
    async rename(source, destination) {
      if (!failed && destination === manifestPath) {
        failed = true;
        throw Object.assign(new Error("synthetic manifest failure"), { code: "EIO" });
      }
      return fs.rename(source, destination);
    },
  };
  await assert.rejects(
    commitBundle(
      root,
      bundle,
      createLegacyUnsafePageAssetBundleCommitterForTests({ fileSystem: failingFs }),
    ),
    (error) => error.code === "COMMIT_INTERRUPTED",
  );
}

test("manifest failure after active-file mutation is recovered forward", async (t) => {
  const root = await temporaryStorage(t);
  const first = makeBundle();
  await commitBundle(root, first);
  const second = makeBundle({
    title: "Replacement",
    bytes: { "reference-diagram": "replacement asset" },
  });
  await interruptAtManifest(root, second);

  assert.equal(manifestEntry(await readManifest(root)).generatedHash, first.candidate.generatedHash);
  const recovery = await new SafePageCommitter().recover(root);
  assert.equal(recovery.status, "recovered");
  assert.equal(manifestEntry(await readManifest(root)).generatedHash, second.candidate.generatedHash);
});

test("restart recovers a crash after partial asset activation", async (t) => {
  const root = await temporaryStorage(t);
  const blocks = [
    assetBlock("image", "a", "a.png"),
    assetBlock("image", "b", "b.png"),
  ];
  const first = makeBundle({ blocks });
  await commitBundle(root, first);
  const before = await readBundleState(root, first);
  const second = makeBundle({
    blocks,
    title: "Replacement",
    bytes: { "reference-a": "new a", "reference-b": "new b" },
  });
  const resolvedRoot = await fs.realpath(root);
  const secondAssetTarget = path.join(resolvedRoot, second.assetPlan.assets[1].targetRelativePath);
  let activationFailed = false;
  let rollbackFailed = false;
  const crashingFs = {
    ...fs,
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
      return fs.rename(source, destination);
    },
  };
  await assert.rejects(commitBundle(
    root,
    second,
    createLegacyUnsafePageAssetBundleCommitterForTests({ fileSystem: crashingFs }),
  ));

  const recovery = await new SafePageCommitter().recover(root);
  assert.equal(recovery.status, "rolled_back");
  assert.deepEqual(await readBundleState(root, first), before);
});

test("restart recovers a crash after all assets but before Markdown", async (t) => {
  const root = await temporaryStorage(t);
  const first = makeBundle();
  await commitBundle(root, first);
  const before = await readBundleState(root, first);
  const second = makeBundle({
    title: "Replacement",
    bytes: { "reference-diagram": "replacement asset" },
  });
  const markdownTarget = path.join(await fs.realpath(root), second.candidate.targetRelativePath);
  let activationFailed = false;
  let rollbackFailed = false;
  const crashingFs = {
    ...fs,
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
      return fs.rename(source, destination);
    },
  };
  await assert.rejects(commitBundle(
    root,
    second,
    createLegacyUnsafePageAssetBundleCommitterForTests({ fileSystem: crashingFs }),
  ));

  const recovery = await new SafePageCommitter().recover(root);
  assert.equal(recovery.status, "rolled_back");
  assert.deepEqual(await readBundleState(root, first), before);
});

test("restart finishes a crash after Markdown activation but before manifest", async (t) => {
  const root = await temporaryStorage(t);
  const bundle = makeBundle();
  await interruptAtManifest(root, bundle);

  const recovery = await new SafePageCommitter().recover(root);
  assert.equal(recovery.status, "recovered");
  assert.equal((await readBundleState(root, bundle)).markdown, bundle.candidate.markdown);
});

test("interrupted DocNest-created assets are not reported as user conflicts", async (t) => {
  const root = await temporaryStorage(t);
  const bundle = makeBundle();
  const markdownTarget = path.join(await fs.realpath(root), bundle.candidate.targetRelativePath);
  const assetTarget = path.join(await fs.realpath(root), bundle.assetPlan.assets[0].targetRelativePath);
  let activationFailed = false;
  let rollbackFailed = false;
  const crashingFs = {
    ...fs,
    async rename(source, destination) {
      if (!activationFailed && destination === markdownTarget
        && String(source).includes(".docnest-stage-")) {
        activationFailed = true;
        throw Object.assign(new Error("crash before Markdown"), { code: "EIO" });
      }
      return fs.rename(source, destination);
    },
    async rm(target, options) {
      if (activationFailed && !rollbackFailed && target === assetTarget) {
        rollbackFailed = true;
        throw Object.assign(new Error("process stopped before cleanup"), { code: "EIO" });
      }
      return fs.rm(target, options);
    },
  };
  await assert.rejects(commitBundle(
    root,
    bundle,
    createLegacyUnsafePageAssetBundleCommitterForTests({ fileSystem: crashingFs }),
  ));

  const recovery = await new SafePageCommitter().recover(root);
  assert.equal(recovery.status, "rolled_back");
  await assert.rejects(fs.access(assetTarget));
});

test("manifest activation occurs only after the complete bundle is active", async (t) => {
  const root = await temporaryStorage(t);
  const bundle = makeBundle();
  const resolvedRoot = await fs.realpath(root);
  const manifestPath = path.join(resolvedRoot, ".docnest", "manifest.json");
  const pagePath = path.join(resolvedRoot, bundle.candidate.targetRelativePath);
  const assetPath = path.join(resolvedRoot, bundle.assetPlan.assets[0].targetRelativePath);
  let completeAtManifest = false;
  const observingFs = {
    ...fs,
    async rename(source, destination) {
      if (destination === manifestPath) {
        completeAtManifest = sha256(await fs.readFile(pagePath)) === bundle.candidate.generatedHash
          && sha256(await fs.readFile(assetPath)) === bundle.assetCandidates[0].contentHash;
      }
      return fs.rename(source, destination);
    },
  };

  await commitBundle(
    root,
    bundle,
    createLegacyUnsafePageAssetBundleCommitterForTests({ fileSystem: observingFs }),
  );
  assert.equal(completeAtManifest, true);
});

test("the committed source map matches the exact active Markdown", async (t) => {
  const root = await temporaryStorage(t);
  const bundle = makeBundle();
  await commitBundle(root, bundle);
  const markdown = await fs.readFile(path.join(root, bundle.candidate.targetRelativePath), "utf8");
  const entry = manifestEntry(await readManifest(root));

  assert.equal(sha256(markdown), entry.generatedHash);
  assert.equal(entry.sourceMap.markdownHash, entry.generatedHash);
  assert.deepEqual(entry.sourceMap, bundle.candidate.sourceMap);
});

test("committed asset hashes match active bytes", async (t) => {
  const root = await temporaryStorage(t);
  const bundle = makeBundle();
  await commitBundle(root, bundle);
  const entry = manifestEntry(await readManifest(root));

  for (const asset of entry.assets.filter((item) => item.required)) {
    assert.equal(sha256(await fs.readFile(path.join(root, asset.targetRelativePath))), asset.contentHash);
  }
});

test("stale previously managed assets remain present and owned", async (t) => {
  const root = await temporaryStorage(t);
  const first = makeBundle();
  await commitBundle(root, first);
  const oldAssetPath = path.join(root, first.assetPlan.assets[0].targetRelativePath);
  const second = makeBundle({ title: "No assets", blocks: [], includeReferences: [] });

  await commitBundle(root, second);
  assert.deepEqual(await fs.readFile(oldAssetPath), Buffer.from("bytes:reference-diagram"));
  const stale = manifestEntry(await readManifest(root)).assets[0];
  assert.equal(stale.required, false);
  assert.equal(stale.targetRelativePath, first.assetPlan.assets[0].targetRelativePath);
});

test("unmanaged neighboring files remain untouched", async (t) => {
  const root = await temporaryStorage(t);
  const neighbor = path.join(root, "Architecture", "notes.txt");
  await fs.mkdir(path.dirname(neighbor), { recursive: true });
  await fs.writeFile(neighbor, "keep me");

  await commitBundle(root, makeBundle());
  assert.equal(await fs.readFile(neighbor, "utf8"), "keep me");
});

test("a missing configured storage root is not recreated", async (t) => {
  const parent = await temporaryStorage(t);
  const missing = path.join(parent, "missing-volume");

  await assert.rejects(
    commitBundle(missing, makeBundle()),
    (error) => error.code === "STORAGE_UNAVAILABLE",
  );
  await assert.rejects(fs.access(missing));
});

test("symlink path escapes are rejected", async (t) => {
  const root = await temporaryStorage(t);
  const outside = await temporaryStorage(t);
  await fs.mkdir(path.join(root, "Architecture"), { recursive: true });
  await fs.symlink(outside, path.join(root, "Architecture", "assets"));

  await assert.rejects(
    commitBundle(root, makeBundle()),
    (error) => error.code === "UNSAFE_PATH",
  );
  assert.deepEqual(await fs.readdir(outside), []);
});

test("restart rolls back an interruption after intent but before activation", async (t) => {
  const root = await temporaryStorage(t);
  const first = makeBundle();
  await commitBundle(root, first);
  const before = await readBundleState(root, first);
  const second = makeBundle({
    title: "Replacement",
    bytes: { "reference-diagram": "replacement asset" },
  });
  const resolvedRoot = await fs.realpath(root);
  const intentPath = path.join(resolvedRoot, ".docnest", "page-commit-intent.json");
  const pagePath = path.join(resolvedRoot, second.candidate.targetRelativePath);
  let intentActive = false;
  let interrupted = false;
  const crashingFs = {
    ...fs,
    async rename(source, destination) {
      const result = await fs.rename(source, destination);
      if (destination === intentPath) intentActive = true;
      return result;
    },
    async lstat(target) {
      if (intentActive && !interrupted && target === pagePath) {
        interrupted = true;
        throw Object.assign(new Error("process stopped before activation"), { code: "EIO" });
      }
      return fs.lstat(target);
    },
  };
  await assert.rejects(commitBundle(
    root,
    second,
    createLegacyUnsafePageAssetBundleCommitterForTests({ fileSystem: crashingFs }),
  ));

  const recovery = await new SafePageCommitter().recover(root);
  assert.equal(recovery.status, "rolled_back");
  assert.deepEqual(await readBundleState(root, first), before);
});

test("restart finishes cleanup after manifest advancement", async (t) => {
  const root = await temporaryStorage(t);
  const first = makeBundle();
  await commitBundle(root, first);
  const second = makeBundle({
    title: "Replacement",
    bytes: { "reference-diagram": "replacement asset" },
  });
  let cleanupFailed = false;
  const cleanupFailingFs = {
    ...fs,
    async rm(target, options) {
      if (!cleanupFailed && String(target).includes(".docnest-backup-")) {
        cleanupFailed = true;
        throw Object.assign(new Error("cleanup interrupted"), { code: "EIO" });
      }
      return fs.rm(target, options);
    },
  };

  const result = await commitBundle(
    root,
    second,
    createLegacyUnsafePageAssetBundleCommitterForTests({ fileSystem: cleanupFailingFs }),
  );
  assert.equal(result.status, "committed");
  assert.equal(result.recoveryPending, true);
  assert.equal(manifestEntry(await readManifest(root)).generatedHash, second.candidate.generatedHash);

  assert.equal((await new SafePageCommitter().recover(root)).status, "recovered");
  assert.equal((await new SafePageCommitter().recover(root)).status, "none");
});

test("recovery is idempotent after completing an interrupted commit", async (t) => {
  const root = await temporaryStorage(t);
  const bundle = makeBundle();
  await interruptAtManifest(root, bundle);

  assert.equal((await new SafePageCommitter().recover(root)).status, "recovered");
  assert.equal((await new SafePageCommitter().recover(root)).status, "none");
});

test("a repeated identical commit is deterministic and safe", async (t) => {
  const root = await temporaryStorage(t);
  const first = makeBundle();
  await commitBundle(root, first);
  const before = await readBundleState(root, first);
  const repeated = makeBundle({ includeReferences: [] });

  const result = await commitBundle(root, repeated);
  assert.equal(result.status, "unchanged");
  assert.deepEqual(await readBundleState(root, repeated), before);
});
