const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const { planPageAssets } = require("../../code/packages/sync-core/src/asset-planner.cjs");
const { createAssetCandidate } = require("../../code/packages/sync-core/src/asset-candidate.cjs");
const { convertPageToCandidate } = require("../../code/packages/sync-core/src/markdown-converter.cjs");
const { SyncEngine, SYNC_MODES } = require("../../code/packages/sync-core/src/sync-engine.cjs");
const { SafePageCommitter } = require("../../code/packages/storage/src/safe-page-commit.cjs");
const { SyncProjectStorage } = require("../../code/packages/storage/src/sync-project-storage.cjs");

const PROJECT_ID = "project-1";
const ROOT_ID = "root";
const REMOVED_ID = "removed";
const FULL_TIME = "2026-09-25T13:00:00.000Z";

async function temporaryStorage(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-removal-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

function paragraph(id, text) {
  return { id, type: "paragraph", richText: [{ text }], children: [] };
}

function image(id, name = `${id}.png`) {
  return {
    id,
    type: "image",
    assetReference: { referenceId: id, name },
    caption: [{ text: "Image" }],
    children: [],
  };
}

function page(pageId, title, blocks = [paragraph(`block-${pageId}`, title)]) {
  return { pageId, title, blocks };
}

async function commitPage(storage, root, input, targetRelativePath) {
  const assetPlan = planPageAssets({ page: input, pageRelativeMarkdownPath: targetRelativePath });
  const candidate = convertPageToCandidate({
    projectId: PROJECT_ID,
    targetRelativePath,
    page: input,
    referenceContext: {
      pageTargets: { [ROOT_ID]: "index.md", [REMOVED_ID]: "Removed/index.md" },
      assetTargets: assetPlan.assetTargets,
    },
  });
  const assetCandidates = assetPlan.assets.map((asset) => createAssetCandidate({
    referenceId: asset.referenceId,
    sourceBlockId: asset.sourceBlockId,
    targetRelativePath: asset.targetRelativePath,
    bytes: Buffer.from(`bytes:${asset.referenceId}`),
  }));
  await storage.commitBundle({ storageRoot: root, candidate, assetPlan, assetCandidates });
  return { candidate, assetPlan };
}

async function readManifest(root) {
  return JSON.parse(await fs.readFile(path.join(root, ".docnest", "manifest.json"), "utf8"));
}

function entryFor(value, pageId) {
  return value.pages.find((entry) => entry.projectId === PROJECT_ID && entry.pageId === pageId);
}

function projectFor(value) {
  return value.projects.find((project) => project.projectId === PROJECT_ID);
}

function candidateFromEntry(entry, overrides = {}) {
  const candidate = {
    projectId: PROJECT_ID,
    pageId: REMOVED_ID,
    priorManagedPath: entry.targetRelativePath,
    priorCommitted: {
      generatedHash: entry.generatedHash,
      ownershipId: entry.ownershipId,
      validAtRunStart: true,
      assets: (entry.assets || []).map((asset) => ({ ...asset })),
    },
    evidence: {
      mode: "full",
      rootPageId: ROOT_ID,
      completedAt: FULL_TIME,
      hierarchyComplete: true,
      generation: 1,
    },
  };
  return {
    ...candidate,
    ...overrides,
    priorCommitted: { ...candidate.priorCommitted, ...(overrides.priorCommitted || {}) },
    evidence: { ...candidate.evidence, ...(overrides.evidence || {}) },
  };
}

async function setupConfirmed(t, options = {}) {
  const root = await temporaryStorage(t);
  const storage = new SyncProjectStorage();
  await commitPage(storage, root, page(ROOT_ID, "Project"), "index.md");
  const blocks = options.blocks || [
    paragraph("removed-text", "Managed body"),
    ...(options.assetCount === 0 ? [] : [image("asset-a")]),
    ...(options.assetCount >= 2 ? [image("asset-b")] : []),
  ];
  await commitPage(storage, root, page(REMOVED_ID, "Removed", blocks), "Removed/index.md");
  if (options.staleRemovedAsset) {
    await commitPage(
      storage,
      root,
      page(REMOVED_ID, "Removed", [paragraph("removed-text", "Managed body")]),
      "Removed/index.md",
    );
  }
  const before = await readManifest(root);
  const entry = entryFor(before, REMOVED_ID);
  await storage.saveProjectState({
    storageRoot: root,
    project: {
      projectId: PROJECT_ID,
      rootPageId: ROOT_ID,
      authoritativeHierarchy: [{ pageId: ROOT_ID, parentPageId: null, title: "Project" }],
      content: [
        { pageId: ROOT_ID, revision: "root-r1", pageReferenceIds: [] },
        { pageId: REMOVED_ID, revision: "removed-r1", pageReferenceIds: [] },
      ],
      lastSuccessfulSyncAt: FULL_TIME,
      lastHierarchyDiscovery: { completedAt: FULL_TIME, complete: true },
      lastFullReconciliationAt: FULL_TIME,
      fullReconciliationGeneration: 1,
    },
  });
  return {
    root,
    storage,
    candidate: candidateFromEntry(entry),
    entry,
    managedPaths: [entry.targetRelativePath, ...(entry.assets || []).map((asset) => asset.targetRelativePath)],
  };
}

async function exists(target) {
  try {
    await fs.access(target);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

test("confirmed unchanged managed page can be safely removed", async (t) => {
  const state = await setupConfirmed(t, { assetCount: 0 });
  const result = await state.storage.applyRemovalCandidate({
    storageRoot: state.root,
    candidate: state.candidate,
  });

  assert.equal(result.status, "removed");
  assert.equal(result.filesRemoved, 1);
  assert.equal(await exists(path.join(state.root, state.entry.targetRelativePath)), false);
});

test("a candidate emitted by Capability 09 is accepted by Storage revalidation", async (t) => {
  const state = await setupConfirmed(t, { assetCount: 0 });
  const engine = new SyncEngine({
    reader: {
      async retrievePage(pageId) {
        return { id: pageId, last_edited_time: "root-r1" };
      },
      async readPage() {
        throw new Error("unchanged root content should not be retrieved");
      },
    },
    hierarchyDiscovery: {
      async discover() {
        return {
          rootPageId: ROOT_ID,
          nodes: [{ pageId: ROOT_ID, parentPageId: null, title: "Project" }],
          complete: true,
          failures: [],
        };
      },
    },
    assetRetriever: {
      async retrieve() {
        throw new Error("no assets should be retrieved");
      },
    },
    storage: state.storage,
    clock: () => "2026-09-25T14:00:00.000Z",
  });
  const run = await engine.run({
    projectId: PROJECT_ID,
    rootPageId: ROOT_ID,
    storageRoot: state.root,
    mode: SYNC_MODES.FULL,
  });
  assert.equal(run.outcome, "success");
  assert.equal(run.removalCandidates.length, 1);
  assert.equal(run.removalCandidates[0].evidence.generation, 2);

  const result = await state.storage.applyRemovalCandidate({
    storageRoot: state.root,
    candidate: run.removalCandidates[0],
  });
  assert.equal(result.status, "removed");
});

test("all manifest-owned assets are removed with the page", async (t) => {
  const state = await setupConfirmed(t, { assetCount: 2 });
  const result = await state.storage.applyRemovalCandidate({
    storageRoot: state.root,
    candidate: state.candidate,
  });

  assert.equal(result.filesRemoved, 3);
  for (const relativePath of state.managedPaths) {
    assert.equal(await exists(path.join(state.root, relativePath)), false);
  }
});

test("stale assets still owned by the removed page are safely removed", async (t) => {
  const state = await setupConfirmed(t, { staleRemovedAsset: true });
  assert.equal(state.entry.assets[0].required, false);
  const stalePath = path.join(state.root, state.entry.assets[0].targetRelativePath);
  await fs.access(stalePath);

  const result = await state.storage.applyRemovalCandidate({ storageRoot: state.root, candidate: state.candidate });
  assert.equal(result.status, "removed");
  assert.equal(await exists(stalePath), false);
});

test("stale managed assets on a live page are outside page-removal cleanup", async (t) => {
  const state = await setupConfirmed(t, { assetCount: 0 });
  await commitPage(
    state.storage,
    state.root,
    page(ROOT_ID, "Project", [paragraph("root", "Root"), image("root-stale")]),
    "index.md",
  );
  await commitPage(
    state.storage,
    state.root,
    page(ROOT_ID, "Project", [paragraph("root", "Root")]),
    "index.md",
  );
  const liveEntry = entryFor(await readManifest(state.root), ROOT_ID);
  const stale = liveEntry.assets.find((asset) => asset.referenceId === "root-stale");
  assert.equal(stale.required, false);

  await state.storage.applyRemovalCandidate({ storageRoot: state.root, candidate: state.candidate });
  await fs.access(path.join(state.root, stale.targetRelativePath));
  assert.ok(entryFor(await readManifest(state.root), ROOT_ID));
});

test("stale Full evidence is rejected without touching files", async (t) => {
  const state = await setupConfirmed(t);
  const stale = candidateFromEntry(state.entry, { evidence: { generation: 2 } });
  const result = await state.storage.applyRemovalCandidate({ storageRoot: state.root, candidate: stale });
  assert.equal(result.status, "stale_evidence");
  for (const relativePath of state.managedPaths) await fs.access(path.join(state.root, relativePath));
});

for (const [name, evidence] of [
  ["Incremental-derived absence", { mode: "incremental" }],
  ["Refresh-Hierarchy absence", { mode: "refresh_hierarchy" }],
  ["incomplete Full evidence", { hierarchyComplete: false }],
]) {
  test(`${name} cannot be applied`, async (t) => {
    const state = await setupConfirmed(t);
    const invalid = candidateFromEntry(state.entry, { evidence });
    await assert.rejects(
      state.storage.applyRemovalCandidate({ storageRoot: state.root, candidate: invalid }),
      (error) => error.code === "INVALID_REMOVAL_CANDIDATE",
    );
    for (const relativePath of state.managedPaths) await fs.access(path.join(state.root, relativePath));
  });
}

test("a current Markdown local edit blocks the complete removal", async (t) => {
  const state = await setupConfirmed(t);
  const pagePath = path.join(state.root, state.entry.targetRelativePath);
  await fs.writeFile(pagePath, "# Local edit\n");
  const result = await state.storage.applyRemovalCandidate({ storageRoot: state.root, candidate: state.candidate });

  assert.equal(result.status, "conflict");
  assert.equal(result.fileKind, "page");
  assert.equal(await fs.readFile(pagePath, "utf8"), "# Local edit\n");
  for (const asset of state.entry.assets || []) await fs.access(path.join(state.root, asset.targetRelativePath));
  assert.ok(entryFor(await readManifest(state.root), REMOVED_ID));
});

test("a current managed-asset local edit blocks the complete removal", async (t) => {
  const state = await setupConfirmed(t);
  const asset = state.entry.assets[0];
  const assetPath = path.join(state.root, asset.targetRelativePath);
  await fs.writeFile(assetPath, "local asset edit");
  const result = await state.storage.applyRemovalCandidate({ storageRoot: state.root, candidate: state.candidate });

  assert.equal(result.status, "conflict");
  assert.equal(result.fileKind, "asset");
  assert.equal(await fs.readFile(assetPath, "utf8"), "local asset edit");
  await fs.access(path.join(state.root, state.entry.targetRelativePath));
  assert.ok(entryFor(await readManifest(state.root), REMOVED_ID));
});

test("persistent conflict protection invalidates previously issued removal evidence", async (t) => {
  const state = await setupConfirmed(t, { assetCount: 0 });
  const pagePath = path.join(state.root, state.entry.targetRelativePath);
  const generated = await fs.readFile(pagePath);
  await fs.writeFile(pagePath, "# Local protected edit\n");
  await state.storage.recordConflict({
    storageRoot: state.root,
    projectId: PROJECT_ID,
    pageId: REMOVED_ID,
  });
  await fs.writeFile(pagePath, generated);

  const result = await state.storage.applyRemovalCandidate({
    storageRoot: state.root,
    candidate: state.candidate,
  });

  assert.equal(result.status, "conflict");
  assert.equal(result.reason, "protected_conflict");
  assert.equal(await exists(pagePath), true);
  assert.equal(entryFor(await readManifest(state.root), REMOVED_ID).conflict.state, "unresolved");
});

test("an unmanaged neighboring file survives removal", async (t) => {
  const state = await setupConfirmed(t, { assetCount: 0 });
  const neighbor = path.join(state.root, "Removed", "notes.txt");
  await fs.writeFile(neighbor, "keep");
  await state.storage.applyRemovalCandidate({ storageRoot: state.root, candidate: state.candidate });
  assert.equal(await fs.readFile(neighbor, "utf8"), "keep");
});

test("an unmanaged file inside assets survives removal", async (t) => {
  const state = await setupConfirmed(t);
  const neighbor = path.join(state.root, "Removed", "assets", "user.txt");
  await fs.writeFile(neighbor, "keep");
  await state.storage.applyRemovalCandidate({ storageRoot: state.root, candidate: state.candidate });
  assert.equal(await fs.readFile(neighbor, "utf8"), "keep");
  assert.equal(await exists(path.join(state.root, state.entry.assets[0].targetRelativePath)), false);
});

test("a child page directory and files are not recursively removed with its parent", async (t) => {
  const state = await setupConfirmed(t, { assetCount: 0 });
  const childStorage = new SyncProjectStorage();
  await commitPage(
    childStorage,
    state.root,
    page("child", "Child", [paragraph("child-body", "Child body")]),
    "Removed/Child/index.md",
  );
  const childPath = path.join(state.root, "Removed", "Child", "index.md");
  await state.storage.applyRemovalCandidate({ storageRoot: state.root, candidate: state.candidate });

  assert.equal(await fs.readFile(childPath, "utf8"), "# Child\n\nChild body\n");
  assert.ok(entryFor(await readManifest(state.root), "child"));
});

test("page and asset directories are removed only when empty", async (t) => {
  const state = await setupConfirmed(t);
  await state.storage.applyRemovalCandidate({ storageRoot: state.root, candidate: state.candidate });
  assert.equal(await exists(path.join(state.root, "Removed", "assets")), false);
  assert.equal(await exists(path.join(state.root, "Removed")), false);
  await fs.access(state.root);
});

test("relocation and current hierarchy membership invalidate removal evidence", async (t) => {
  const state = await setupConfirmed(t, { assetCount: 0 });
  await state.storage.relocatePage({
    storageRoot: state.root,
    projectId: PROJECT_ID,
    pageId: REMOVED_ID,
    targetRelativePath: "Renamed/index.md",
  });
  const current = projectFor(await readManifest(state.root));
  await state.storage.saveProjectState({
    storageRoot: state.root,
    project: {
      ...current,
      authoritativeHierarchy: [
        { pageId: ROOT_ID, parentPageId: null, title: "Project" },
        { pageId: REMOVED_ID, parentPageId: ROOT_ID, title: "Renamed" },
      ],
    },
  });
  const result = await state.storage.applyRemovalCandidate({ storageRoot: state.root, candidate: state.candidate });

  assert.equal(result.status, "stale_evidence");
  await fs.access(path.join(state.root, "Renamed", "index.md"));
});

function crashingCommitter(baseFs, behavior) {
  return new SafePageCommitter({
    fileSystem: {
      ...baseFs,
      ...behavior,
    },
  });
}

test("interruption before any managed file move restores the prior committed state", async (t) => {
  const state = await setupConfirmed(t);
  let failed = false;
  const committer = crashingCommitter(fs, {
    async rename(source, destination) {
      if (!failed && String(destination).includes(".docnest-remove-")) {
        failed = true;
        throw Object.assign(new Error("stop before move"), { code: "EIO" });
      }
      return fs.rename(source, destination);
    },
  });
  await assert.rejects(
    committer.removeManagedPage({ storageRoot: state.root, candidate: state.candidate }),
    (error) => error.code === "REMOVAL_FAILED",
  );
  for (const relativePath of state.managedPaths) await fs.access(path.join(state.root, relativePath));
  assert.equal((await new SafePageCommitter().recover(state.root)).status, "none");
});

function partialMoveCrashFs(moveCountBeforeCrash) {
  let removalMoves = 0;
  let activationFailed = false;
  let rollbackFailed = false;
  return {
    ...fs,
    async rename(source, destination) {
      if (!activationFailed && String(destination).includes(".docnest-remove-")) {
        if (removalMoves === moveCountBeforeCrash) {
          activationFailed = true;
          throw Object.assign(new Error("synthetic removal interruption"), { code: "EIO" });
        }
        removalMoves += 1;
      } else if (activationFailed && !rollbackFailed && String(source).includes(".docnest-remove-")) {
        rollbackFailed = true;
        throw Object.assign(new Error("process stopped during restoration"), { code: "EIO" });
      }
      return fs.rename(source, destination);
    },
  };
}

for (const [name, movedBeforeCrash] of [
  ["Markdown move", 1],
  ["partial asset moves", 2],
]) {
  test(`crash after ${name} is recoverable`, async (t) => {
    const state = await setupConfirmed(t, { assetCount: 2 });
    const committer = new SafePageCommitter({ fileSystem: partialMoveCrashFs(movedBeforeCrash) });
    await assert.rejects(
      committer.removeManagedPage({ storageRoot: state.root, candidate: state.candidate }),
    );

    const recovery = await new SafePageCommitter().recover(state.root);
    assert.equal(recovery.status, "rolled_back");
    assert.equal(recovery.operation, "managed_removal");
    for (const relativePath of state.managedPaths) await fs.access(path.join(state.root, relativePath));
    assert.ok(entryFor(await readManifest(state.root), REMOVED_ID));
  });
}

test("crash after all moves before manifest advancement is recoverable", async (t) => {
  const state = await setupConfirmed(t, { assetCount: 2 });
  const resolvedRoot = await fs.realpath(state.root);
  const manifestPath = path.join(resolvedRoot, ".docnest", "manifest.json");
  let manifestFailed = false;
  let rollbackFailed = false;
  const crashingFs = {
    ...fs,
    async rename(source, destination) {
      if (!manifestFailed && destination === manifestPath) {
        manifestFailed = true;
        throw Object.assign(new Error("manifest interrupted"), { code: "EIO" });
      }
      if (manifestFailed && !rollbackFailed && String(source).includes(".docnest-remove-")) {
        rollbackFailed = true;
        throw Object.assign(new Error("restore interrupted"), { code: "EIO" });
      }
      return fs.rename(source, destination);
    },
  };
  await assert.rejects(
    new SafePageCommitter({ fileSystem: crashingFs }).removeManagedPage({
      storageRoot: state.root,
      candidate: state.candidate,
    }),
  );

  assert.equal((await new SafePageCommitter().recover(state.root)).status, "rolled_back");
  for (const relativePath of state.managedPaths) await fs.access(path.join(state.root, relativePath));
  assert.ok(entryFor(await readManifest(state.root), REMOVED_ID));
});

test("crash after manifest advancement finishes cleanup safely", async (t) => {
  const state = await setupConfirmed(t);
  let cleanupFailed = false;
  const cleanupFs = {
    ...fs,
    async rm(target, options) {
      if (!cleanupFailed && String(target).includes(".docnest-remove-")) {
        cleanupFailed = true;
        throw Object.assign(new Error("cleanup interrupted"), { code: "EIO" });
      }
      return fs.rm(target, options);
    },
  };
  const result = await new SafePageCommitter({ fileSystem: cleanupFs }).removeManagedPage({
    storageRoot: state.root,
    candidate: state.candidate,
  });
  assert.equal(result.status, "removed");
  assert.equal(result.recoveryPending, true);
  assert.equal(entryFor(await readManifest(state.root), REMOVED_ID), undefined);

  const recovery = await new SafePageCommitter().recover(state.root);
  assert.equal(recovery.status, "recovered");
  assert.equal(recovery.operation, "managed_removal");
  assert.equal((await new SafePageCommitter().recover(state.root)).status, "none");
});

test("interruption during empty-directory cleanup is idempotently recoverable", async (t) => {
  const state = await setupConfirmed(t);
  let cleanupFailed = false;
  const removedDirectory = path.join(await fs.realpath(state.root), "Removed");
  const cleanupFs = {
    ...fs,
    async rmdir(target) {
      if (!cleanupFailed && target === removedDirectory) {
        cleanupFailed = true;
        throw Object.assign(new Error("directory cleanup interrupted"), { code: "EIO" });
      }
      return fs.rmdir(target);
    },
  };
  const result = await new SafePageCommitter({ fileSystem: cleanupFs }).removeManagedPage({
    storageRoot: state.root,
    candidate: state.candidate,
  });
  assert.equal(result.recoveryPending, true);
  assert.equal((await new SafePageCommitter().recover(state.root)).status, "recovered");
  assert.equal(await exists(removedDirectory), false);
  assert.equal((await new SafePageCommitter().recover(state.root)).status, "none");
});

test("manifest advances only after every managed active path is absent", async (t) => {
  const state = await setupConfirmed(t, { assetCount: 2 });
  const resolvedRoot = await fs.realpath(state.root);
  const manifestPath = path.join(resolvedRoot, ".docnest", "manifest.json");
  let safeAtManifest = false;
  const observingFs = {
    ...fs,
    async rename(source, destination) {
      if (destination === manifestPath) {
        safeAtManifest = (await Promise.all(state.managedPaths.map((relativePath) =>
          exists(path.join(resolvedRoot, relativePath))))).every((present) => present === false);
      }
      return fs.rename(source, destination);
    },
  };
  await new SafePageCommitter({ fileSystem: observingFs }).removeManagedPage({
    storageRoot: state.root,
    candidate: state.candidate,
  });
  assert.equal(safeAtManifest, true);
});

test("committed manifest and content state no longer describe a removed page", async (t) => {
  const state = await setupConfirmed(t);
  await state.storage.applyRemovalCandidate({ storageRoot: state.root, candidate: state.candidate });
  const value = await readManifest(state.root);
  assert.equal(entryFor(value, REMOVED_ID), undefined);
  assert.equal(projectFor(value).content.some((page) => page.pageId === REMOVED_ID), false);
  assert.equal(projectFor(value).lastFullReconciliationAt, FULL_TIME);
  assert.equal(projectFor(value).fullReconciliationGeneration, 1);
});

test("removal execution has no Notion dependency and returns no private content", async (t) => {
  const state = await setupConfirmed(t);
  const result = await new SafePageCommitter().removeManagedPage({
    storageRoot: state.root,
    candidate: state.candidate,
  });
  assert.equal(result.status, "removed");
  assert.doesNotMatch(JSON.stringify(result), /Managed body|bytes:asset/);
});

test("a repeated stale candidate cannot remove a newly recreated page ownership", async (t) => {
  const state = await setupConfirmed(t, { assetCount: 0 });
  await state.storage.applyRemovalCandidate({ storageRoot: state.root, candidate: state.candidate });
  await commitPage(
    new SyncProjectStorage(),
    state.root,
    page(REMOVED_ID, "Removed", [paragraph("removed-text", "Managed body")]),
    "Removed/index.md",
  );
  const recreated = entryFor(await readManifest(state.root), REMOVED_ID);
  assert.notEqual(recreated.ownershipId, state.entry.ownershipId);

  const replay = await state.storage.applyRemovalCandidate({ storageRoot: state.root, candidate: state.candidate });
  assert.equal(replay.status, "stale_evidence");
  await fs.access(path.join(state.root, recreated.targetRelativePath));
});

test("managed removal logic remains inside Storage/Safety", async () => {
  const engineSource = await fs.readFile(
    path.join(__dirname, "../../code/packages/sync-core/src/sync-engine.cjs"),
    "utf8",
  );
  assert.doesNotMatch(engineSource, /node:fs|\.rm\(|\.rename\(|unlink\(/);
});
