const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const {
  CONFLICT_ACTIONS,
  ConflictResolver,
} = require("../../code/packages/sync-core/src/conflict-resolver.cjs");
const { createNormalizedPage } = require("../../code/packages/sync-core/src/normalized-page.cjs");
const { planPageAssets } = require("../../code/packages/sync-core/src/asset-planner.cjs");
const { createAssetCandidate } = require("../../code/packages/sync-core/src/asset-candidate.cjs");
const { convertPageToCandidate } = require("../../code/packages/sync-core/src/markdown-converter.cjs");
const { SyncEngine, SYNC_MODES } = require("../../code/packages/sync-core/src/sync-engine.cjs");
const { SyncProjectStorage } = require("../../code/packages/storage/src/sync-project-storage.cjs");
const { SafePageCommitter } = require("../../code/packages/storage/src/safe-page-commit.cjs");

const PROJECT_ID = "project-conflict";
const ROOT_ID = "root-page";
const FIXED_TIME = "2026-09-25T14:00:00.000Z";

async function temporaryStorage(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-conflict-resolution-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

function paragraph(id, text) {
  return { id, type: "paragraph", richText: [{ text }], children: [] };
}

function image(id) {
  return {
    id,
    type: "image",
    assetReference: { referenceId: id, name: `${id}.png` },
    caption: [],
    children: [],
  };
}

function normalized(title, text, withAsset = true) {
  return createNormalizedPage({
    pageId: ROOT_ID,
    title,
    blocks: [paragraph(`paragraph-${text}`, text), ...(withAsset ? [image("asset-one")] : [])],
  });
}

function fakeReader(record, options = {}) {
  const calls = { metadata: [], content: [] };
  return {
    calls,
    async retrievePage(pageId) {
      calls.metadata.push(pageId);
      if (options.metadataFailure) throw Object.assign(new Error("synthetic failure"), { code: "upstream_failure" });
      return { id: pageId, last_edited_time: options.afterRevision?.() || record.revision };
    },
    async readPage(pageId) {
      calls.content.push(pageId);
      if (options.contentFailure) throw Object.assign(new Error("synthetic failure"), { code: "upstream_failure" });
      return record.page;
    },
  };
}

function fakeAssets(options = {}) {
  const calls = [];
  return {
    calls,
    async retrieve(asset) {
      calls.push(asset.referenceId);
      if (options.fail) throw Object.assign(new Error("synthetic failure"), { code: "retrieval_failed" });
      return createAssetCandidate({
        referenceId: asset.referenceId,
        sourceBlockId: asset.sourceBlockId,
        targetRelativePath: asset.targetRelativePath,
        bytes: Buffer.from(`remote-asset:${options.version || "latest"}`),
      });
    },
  };
}

function fakeDiscovery() {
  return {
    async discover() {
      return {
        rootPageId: ROOT_ID,
        nodes: [{ pageId: ROOT_ID, parentPageId: null, title: "Project" }],
        complete: true,
        failures: [],
      };
    },
  };
}

async function readManifest(root) {
  return JSON.parse(await fs.readFile(path.join(root, ".docnest", "manifest.json"), "utf8"));
}

function entry(value) {
  return value.pages.find((page) => page.projectId === PROJECT_ID && page.pageId === ROOT_ID);
}

async function seed(root, storage = new SyncProjectStorage()) {
  const page = normalized("Project", "generated-v1");
  const targetRelativePath = "index.md";
  const assetPlan = planPageAssets({ page, pageRelativeMarkdownPath: targetRelativePath });
  const candidate = convertPageToCandidate({
    projectId: PROJECT_ID,
    targetRelativePath,
    page,
    referenceContext: { pageTargets: { [ROOT_ID]: targetRelativePath }, assetTargets: assetPlan.assetTargets },
  });
  const assetCandidates = assetPlan.assets.map((asset) => createAssetCandidate({
    referenceId: asset.referenceId,
    sourceBlockId: asset.sourceBlockId,
    targetRelativePath: asset.targetRelativePath,
    bytes: Buffer.from("generated-asset-v1"),
  }));
  await storage.commitBundle({ storageRoot: root, candidate, assetPlan, assetCandidates });
  await storage.saveProjectState({
    storageRoot: root,
    project: {
      projectId: PROJECT_ID,
      rootPageId: ROOT_ID,
      authoritativeHierarchy: [{ pageId: ROOT_ID, parentPageId: null, title: "Project" }],
      content: [{ pageId: ROOT_ID, revision: "r1", pageReferenceIds: [] }],
      lastSuccessfulSyncAt: FIXED_TIME,
      lastHierarchyDiscovery: { completedAt: FIXED_TIME, complete: true },
      lastFullReconciliationAt: null,
      fullReconciliationGeneration: 0,
    },
  });
  return { storage, candidate, assetPlan };
}

async function detectConflict(t, options = {}) {
  const root = await temporaryStorage(t);
  const seeded = await seed(root, options.storage);
  const before = entry(await readManifest(root));
  if (options.assetConflict) {
    await fs.writeFile(path.join(root, before.assets[0].targetRelativePath), "local-asset-edit");
  } else {
    await fs.writeFile(path.join(root, before.targetRelativePath), "# Local edit\n");
  }
  const remote = { page: normalized("Project", "remote-v2"), revision: "r2" };
  const reader = fakeReader(remote);
  const assets = fakeAssets({ version: "v2" });
  const engine = new SyncEngine({
    reader,
    hierarchyDiscovery: fakeDiscovery(),
    assetRetriever: assets,
    storage: seeded.storage,
    clock: () => FIXED_TIME,
  });
  const run = await engine.run({
    projectId: PROJECT_ID,
    rootPageId: ROOT_ID,
    storageRoot: root,
    mode: SYNC_MODES.INCREMENTAL,
  });
  assert.equal(run.summary.conflicted, 1);
  const conflicted = entry(await readManifest(root));
  assert.equal(conflicted.conflict.state, "unresolved");
  return { root, ...seeded, conflicted, remote };
}

function resolutionRequest(state, action) {
  return {
    action,
    projectId: PROJECT_ID,
    rootPageId: ROOT_ID,
    pageId: ROOT_ID,
    storageRoot: state.root,
    conflict: state.conflicted.conflict,
  };
}

function resolverFor(state, options = {}) {
  const reader = options.reader || fakeReader(state.remote);
  const assets = options.assets || fakeAssets({ version: "resolved" });
  return {
    reader,
    assets,
    resolver: new ConflictResolver({
      reader,
      assetRetriever: assets,
      storage: options.storage || state.storage,
    }),
  };
}

test("Later is observation-only and leaves the conflict unresolved", async (t) => {
  const state = await detectConflict(t);
  const beforeManifest = await fs.readFile(path.join(state.root, ".docnest", "manifest.json"));
  const beforeMarkdown = await fs.readFile(path.join(state.root, state.conflicted.targetRelativePath));
  const beforeAsset = await fs.readFile(path.join(state.root, state.conflicted.assets[0].targetRelativePath));
  const subject = resolverFor(state);

  const result = await subject.resolver.resolve(resolutionRequest(state, CONFLICT_ACTIONS.LATER));

  assert.equal(result.status, "deferred");
  assert.deepEqual(subject.reader.calls, { metadata: [], content: [] });
  assert.deepEqual(subject.assets.calls, []);
  assert.deepEqual(await fs.readFile(path.join(state.root, ".docnest", "manifest.json")), beforeManifest);
  assert.deepEqual(await fs.readFile(path.join(state.root, state.conflicted.targetRelativePath)), beforeMarkdown);
  assert.deepEqual(await fs.readFile(path.join(state.root, state.conflicted.assets[0].targetRelativePath)), beforeAsset);
  assert.equal(entry(await readManifest(state.root)).conflict.state, "unresolved");
});

test("Keep Local preserves the bundle and generated baseline across reconstruction", async (t) => {
  const state = await detectConflict(t);
  const baseline = state.conflicted.generatedHash;
  const markdown = await fs.readFile(path.join(state.root, state.conflicted.targetRelativePath));
  const asset = await fs.readFile(path.join(state.root, state.conflicted.assets[0].targetRelativePath));
  const subject = resolverFor(state);

  const result = await subject.resolver.resolve(resolutionRequest(state, CONFLICT_ACTIONS.KEEP_LOCAL));

  assert.equal(result.status, "kept_local");
  assert.deepEqual(subject.reader.calls, { metadata: [], content: [] });
  assert.deepEqual(await fs.readFile(path.join(state.root, state.conflicted.targetRelativePath)), markdown);
  assert.deepEqual(await fs.readFile(path.join(state.root, state.conflicted.assets[0].targetRelativePath)), asset);
  const reconstructed = await new SyncProjectStorage().load({
    storageRoot: state.root,
    projectId: PROJECT_ID,
    rootPageId: ROOT_ID,
  });
  assert.equal(reconstructed.pages[0].entry.conflict.state, "keep_local");
  assert.equal(reconstructed.pages[0].entry.generatedHash, baseline);
  assert.notEqual(reconstructed.pages[0].entry.generatedHash, reconstructed.pages[0].entry.conflict.observedLocalHash);
});

test("Keep Local preserves a locally modified managed asset", async (t) => {
  const state = await detectConflict(t, { assetConflict: true });
  const assetPath = path.join(state.root, state.conflicted.assets[0].targetRelativePath);
  const localAsset = await fs.readFile(assetPath);

  const result = await resolverFor(state).resolver.resolve(
    resolutionRequest(state, CONFLICT_ACTIONS.KEEP_LOCAL),
  );

  assert.equal(result.status, "kept_local");
  assert.deepEqual(await fs.readFile(assetPath), localAsset);
  assert.equal(entry(await readManifest(state.root)).conflict.state, "keep_local");
});

test("Later leaves unresolved protection active for future automatic sync", async (t) => {
  const state = await detectConflict(t);
  await resolverFor(state).resolver.resolve(resolutionRequest(state, CONFLICT_ACTIONS.LATER));
  const protectedMarkdown = await fs.readFile(path.join(state.root, state.conflicted.targetRelativePath));
  const reader = fakeReader({ page: normalized("Project", "remote-v3"), revision: "r3" });
  const assets = fakeAssets({ version: "v3" });

  const result = await new SyncEngine({
    reader,
    hierarchyDiscovery: fakeDiscovery(),
    assetRetriever: assets,
    storage: new SyncProjectStorage(),
  }).run({
    projectId: PROJECT_ID,
    rootPageId: ROOT_ID,
    storageRoot: state.root,
    mode: SYNC_MODES.INCREMENTAL,
  });

  assert.equal(result.summary.conflicted, 1);
  assert.deepEqual(reader.calls.content, []);
  assert.deepEqual(assets.calls, []);
  assert.deepEqual(await fs.readFile(path.join(state.root, state.conflicted.targetRelativePath)), protectedMarkdown);
  assert.equal(entry(await readManifest(state.root)).conflict.state, "unresolved");
});

for (const mode of Object.values(SYNC_MODES)) {
  test(`${mode} inspects metadata but never overwrites Keep Local output`, async (t) => {
    const state = await detectConflict(t);
    await resolverFor(state).resolver.resolve(resolutionRequest(state, CONFLICT_ACTIONS.KEEP_LOCAL));
    const protectedEntry = entry(await readManifest(state.root));
    const markdown = await fs.readFile(path.join(state.root, protectedEntry.targetRelativePath));
    const reader = fakeReader({ page: normalized("Project", "remote-v3"), revision: "r3" });
    const assets = fakeAssets({ version: "v3" });
    const result = await new SyncEngine({
      reader,
      hierarchyDiscovery: fakeDiscovery(),
      assetRetriever: assets,
      storage: new SyncProjectStorage(),
      clock: () => FIXED_TIME,
    }).run({
      projectId: PROJECT_ID,
      rootPageId: ROOT_ID,
      storageRoot: state.root,
      mode,
    });

    assert.equal(result.summary.conflicted, 1);
    assert.deepEqual(reader.calls.content, []);
    assert.deepEqual(assets.calls, []);
    assert.deepEqual(await fs.readFile(path.join(state.root, protectedEntry.targetRelativePath)), markdown);
    assert.deepEqual(result.removalCandidates, []);
    const value = await readManifest(state.root);
    assert.equal(entry(value).conflict.state, "keep_local");
    assert.ok(value.projects[0].authoritativeHierarchy.some((page) => page.pageId === ROOT_ID));
  });
}

test("Replace Latest requires a stable fresh revision and commits the complete bundle", async (t) => {
  const state = await detectConflict(t);
  const subject = resolverFor(state);

  const result = await subject.resolver.resolve(
    resolutionRequest(state, CONFLICT_ACTIONS.REPLACE_LATEST),
  );

  assert.equal(result.status, "replaced");
  assert.deepEqual(subject.reader.calls.metadata, [ROOT_ID, ROOT_ID, ROOT_ID]);
  assert.deepEqual(subject.reader.calls.content, [ROOT_ID]);
  assert.deepEqual(subject.assets.calls, ["asset-one"]);
  const current = entry(await readManifest(state.root));
  assert.equal(current.conflict, undefined);
  assert.match(await fs.readFile(path.join(state.root, current.targetRelativePath), "utf8"), /remote-v2/);
  assert.equal(
    await fs.readFile(path.join(state.root, current.assets[0].targetRelativePath), "utf8"),
    "remote-asset:resolved",
  );
});

test("Replace Latest fails closed when the remote revision changes during retrieval", async (t) => {
  const state = await detectConflict(t);
  let metadataCall = 0;
  const reader = fakeReader(state.remote, {
    afterRevision: () => (++metadataCall === 1 ? "r2" : "r3"),
  });
  const before = await fs.readFile(path.join(state.root, state.conflicted.targetRelativePath));

  const result = await resolverFor(state, { reader }).resolver.resolve(
    resolutionRequest(state, CONFLICT_ACTIONS.REPLACE_LATEST),
  );

  assert.equal(result.status, "failed");
  assert.equal(result.category, "remote_changed_during_resolution");
  assert.deepEqual(await fs.readFile(path.join(state.root, state.conflicted.targetRelativePath)), before);
  assert.equal(entry(await readManifest(state.root)).conflict.state, "unresolved");
});

test("asset retrieval failure preserves the protected local bundle and conflict", async (t) => {
  const state = await detectConflict(t);
  const beforePage = await fs.readFile(path.join(state.root, state.conflicted.targetRelativePath));
  const beforeAsset = await fs.readFile(path.join(state.root, state.conflicted.assets[0].targetRelativePath));

  const result = await resolverFor(state, { assets: fakeAssets({ fail: true }) }).resolver.resolve(
    resolutionRequest(state, CONFLICT_ACTIONS.REPLACE_LATEST),
  );

  assert.equal(result.status, "failed");
  assert.equal(result.category, "retrieval_failed");
  assert.deepEqual(await fs.readFile(path.join(state.root, state.conflicted.targetRelativePath)), beforePage);
  assert.deepEqual(await fs.readFile(path.join(state.root, state.conflicted.assets[0].targetRelativePath)), beforeAsset);
  assert.equal(entry(await readManifest(state.root)).conflict.state, "unresolved");
});

test("Safe Commit failure preserves the protected local bundle and conflict", async (t) => {
  const state = await detectConflict(t);
  const beforePage = await fs.readFile(path.join(state.root, state.conflicted.targetRelativePath));
  const beforeAsset = await fs.readFile(path.join(state.root, state.conflicted.assets[0].targetRelativePath));
  let failed = false;
  const failingFs = {
    ...fs,
    async rename(source, destination) {
      if (!failed && String(source).includes(".docnest-stage-")
        && destination === path.join(await fs.realpath(state.root), state.conflicted.targetRelativePath)) {
        failed = true;
        throw Object.assign(new Error("synthetic activation failure"), { code: "EIO" });
      }
      return fs.rename(source, destination);
    },
  };
  const storage = new SyncProjectStorage({
    committer: new SafePageCommitter({ fileSystem: failingFs }),
  });

  const result = await resolverFor(state, { storage }).resolver.resolve(
    resolutionRequest(state, CONFLICT_ACTIONS.REPLACE_LATEST),
  );

  assert.equal(result.status, "failed");
  assert.equal(result.category, "ACTIVATION_FAILED");
  assert.deepEqual(await fs.readFile(path.join(state.root, state.conflicted.targetRelativePath)), beforePage);
  assert.deepEqual(await fs.readFile(path.join(state.root, state.conflicted.assets[0].targetRelativePath)), beforeAsset);
  assert.equal(entry(await readManifest(state.root)).conflict.state, "unresolved");
});

test("a newer local Markdown edit blocks an old Replace Latest decision", async (t) => {
  const state = await detectConflict(t);
  await fs.writeFile(path.join(state.root, state.conflicted.targetRelativePath), "# Newer local edit\n");

  const result = await resolverFor(state).resolver.resolve(
    resolutionRequest(state, CONFLICT_ACTIONS.REPLACE_LATEST),
  );

  assert.equal(result.status, "conflict_changed");
  assert.equal(await fs.readFile(path.join(state.root, state.conflicted.targetRelativePath), "utf8"), "# Newer local edit\n");
  assert.equal(entry(await readManifest(state.root)).conflict.state, "unresolved");
});

test("a newer managed-asset edit blocks an old Replace Latest decision", async (t) => {
  const state = await detectConflict(t);
  const assetPath = path.join(state.root, state.conflicted.assets[0].targetRelativePath);
  await fs.writeFile(assetPath, "newer-local-asset-edit");

  const result = await resolverFor(state).resolver.resolve(
    resolutionRequest(state, CONFLICT_ACTIONS.REPLACE_LATEST),
  );

  assert.equal(result.status, "conflict_changed");
  assert.equal(await fs.readFile(assetPath, "utf8"), "newer-local-asset-edit");
  assert.equal(entry(await readManifest(state.root)).conflict.state, "unresolved");
});

test("an old decision cannot apply to a newly recreated ownership generation", async (t) => {
  const state = await detectConflict(t);
  const manifestPath = path.join(state.root, ".docnest", "manifest.json");
  const value = await readManifest(state.root);
  const current = entry(value);
  current.ownershipId = "new-ownership-generation";
  current.conflict = { ...current.conflict, ownershipId: current.ownershipId };
  await fs.writeFile(manifestPath, `${JSON.stringify(value, null, 2)}\n`);

  const result = await resolverFor(state).resolver.resolve(
    resolutionRequest(state, CONFLICT_ACTIONS.REPLACE_LATEST),
  );

  assert.equal(result.status, "stale_conflict");
  assert.equal(entry(await readManifest(state.root)).ownershipId, "new-ownership-generation");
});

test("conflict persistence contains hashes and identities but no private page or asset content", async (t) => {
  const state = await detectConflict(t, { assetConflict: true });
  const serialized = await fs.readFile(path.join(state.root, ".docnest", "manifest.json"), "utf8");

  assert.match(serialized, /"conflict"/);
  assert.doesNotMatch(serialized, /Local edit|local-asset-edit|remote-v2|remote-asset/);
  assert.deepEqual(Object.keys(state.conflicted.conflict).sort(), [
    "generatedHash",
    "observedAssets",
    "observedLocalHash",
    "ownershipId",
    "state",
  ]);
});

test("a conflicted page does not prevent an unrelated page from synchronizing", async (t) => {
  const state = await detectConflict(t);
  const unrelated = createNormalizedPage({
    pageId: "unrelated-page",
    title: "Unrelated",
    blocks: [paragraph("unrelated-block", "unrelated")],
  });
  const storage = state.storage;
  const plan = planPageAssets({ page: unrelated, pageRelativeMarkdownPath: "Unrelated/index.md" });
  await storage.commitBundle({
    storageRoot: state.root,
    candidate: convertPageToCandidate({
      projectId: PROJECT_ID,
      targetRelativePath: "Unrelated/index.md",
      page: unrelated,
      referenceContext: { pageTargets: {}, assetTargets: plan.assetTargets },
    }),
    assetPlan: plan,
    assetCandidates: [],
  });
  const before = await readManifest(state.root);
  const project = before.projects[0];
  await storage.saveProjectState({
    storageRoot: state.root,
    project: {
      ...project,
      authoritativeHierarchy: [
        { pageId: ROOT_ID, parentPageId: null, title: "Project" },
        { pageId: "unrelated-page", parentPageId: ROOT_ID, title: "Unrelated" },
      ],
      content: [...project.content, { pageId: "unrelated-page", revision: "u1", pageReferenceIds: [] }],
    },
  });
  const records = new Map([
    [ROOT_ID, state.remote],
    ["unrelated-page", { page: createNormalizedPage({
      pageId: "unrelated-page",
      title: "Unrelated",
      blocks: [paragraph("unrelated-v2", "unrelated-v2")],
    }), revision: "u2" }],
  ]);
  const reader = {
    async retrievePage(pageId) {
      return { id: pageId, last_edited_time: records.get(pageId).revision };
    },
    async readPage(pageId) {
      return records.get(pageId).page;
    },
  };
  const result = await new SyncEngine({
    reader,
    hierarchyDiscovery: fakeDiscovery(),
    assetRetriever: fakeAssets(),
    storage,
  }).run({
    projectId: PROJECT_ID,
    rootPageId: ROOT_ID,
    storageRoot: state.root,
    mode: SYNC_MODES.INCREMENTAL,
  });

  assert.equal(result.summary.conflicted, 1);
  assert.equal(result.summary.committed, 1);
  assert.match(await fs.readFile(path.join(state.root, "Unrelated/index.md"), "utf8"), /unrelated-v2/);
  assert.equal(entry(await readManifest(state.root)).conflict.state, "unresolved");
});
