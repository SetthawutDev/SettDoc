/*
 * Purpose: Checks safe managed removal behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const { planPageAssets } = require("../../packages/sync-core/src/asset-planner.cjs");
const { createAssetCandidate } = require("../../packages/sync-core/src/asset-candidate.cjs");
const { convertPageToCandidate } = require("../../packages/sync-core/src/markdown-converter.cjs");
const { SyncEngine, SYNC_MODES } = require("../../packages/sync-core/src/sync-engine.cjs");

const { nativeFilesystem, createCommitter, createStorage } = require("../helpers/native-storage.cjs");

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
  const storage = createStorage();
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
  const childStorage = createStorage();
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

test("normal managed removal retains empty mirror directories", async (t) => {
  const state = await setupConfirmed(t);
  await state.storage.applyRemovalCandidate({ storageRoot: state.root, candidate: state.candidate });
  assert.deepEqual(await fs.readdir(path.join(state.root, "Removed", "assets")), []);
  assert.deepEqual(await fs.readdir(path.join(state.root, "Removed")), ["assets"]);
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

// Wrap native methods only; transaction metadata and mutations still use the production helper.
function observedCommitter(calls, options = {}) {
  return createCommitter({
    ...options,
    safeFilesystemFactory(root) {
      const native = nativeFilesystem(root);
      return {
        inspectEntry: native.inspectEntry.bind(native),
        publishExclusive: native.publishExclusive.bind(native),
        exchangeEntries: native.exchangeEntries.bind(native),
        async moveExclusive(source, destination) {
          calls.set(source, (calls.get(source) || 0) + 1);
          if (options.failMove) {
            throw Object.assign(new Error("stop before native move"), {
              mutationState: "not_applied", durability: "not_attempted",
            });
          }
          return native.moveExclusive(source, destination);
        },
      };
    },
  });
}

async function managedBytes(state) {
  return Promise.all(state.managedPaths.map((relative) => fs.readFile(path.join(state.root, relative))));
}

async function assertCaptured(state, expected) {
  for (const relative of state.managedPaths) assert.equal(await exists(path.join(state.root, relative)), false);
  const directory = path.join(state.root, ".docnest", "quarantine");
  const captures = await Promise.all((await fs.readdir(directory)).map((name) => fs.readFile(path.join(directory, name))));
  for (const bytes of expected) assert.ok(captures.some((capture) => capture.equals(bytes)));
  assert.equal(entryFor(await readManifest(state.root), REMOVED_ID), undefined);
}

test("native failure before mutation preserves committed state and recovery evidence", async (t) => {
  const state = await setupConfirmed(t);
  const before = await managedBytes(state);
  const manifestBefore = await readManifest(state.root);
  const calls = new Map();
  const result = await observedCommitter(calls, { failMove: true }).removeManagedPage({
    storageRoot: state.root, candidate: state.candidate,
  });
  assert.equal(result.status, "conflict");
  assert.equal(result.reason, "managed_mutation_not_applied");
  assert.equal(calls.size, 1);
  assert.deepEqual(await managedBytes(state), before);
  assert.deepEqual(await readManifest(state.root), manifestBefore);
  assert.equal((await createCommitter().recover(state.root)).status, "conflict");
  assert.deepEqual(await managedBytes(state), before);
  assert.deepEqual(await readManifest(state.root), manifestBefore);
  assert.ok((await fs.readdir(path.join(state.root, ".docnest", "managed-mutations"))).length);
});

for (const [name, checkpoint, index] of [
  ["Markdown move", "after_managed_mutation", 0],
  ["partial asset moves", "after_managed_mutation", 1],
  ["all moves before manifest advancement", "before_managed_manifest_publication", null],
]) {
  test(`native interruption after ${name} recovers without replaying proven moves`, async (t) => {
    const state = await setupConfirmed(t, { assetCount: 2 });
    const before = await managedBytes(state);
    const manifestBefore = await readManifest(state.root);
    const neighbor = path.join(state.root, "Removed", "assets", "user.txt");
    await fs.writeFile(neighbor, "keep");
    const calls = new Map();
    let stopped = false;
    const committer = observedCommitter(calls, {
      safeCommitCheckpoint: async (name, context) => {
        if (name === checkpoint && (index === null || context.participantIndex === index)) {
          stopped = true;
          throw new Error("synthetic process stop");
        }
      },
    });
    await assert.rejects(committer.removeManagedPage({
      storageRoot: state.root, candidate: state.candidate,
    }), /synthetic process stop/);
    assert.equal(stopped, true);
    assert.deepEqual(await readManifest(state.root), manifestBefore);
    assert.equal(calls.size, index === null ? state.managedPaths.length : index + 1);
    assert.equal((await observedCommitter(calls).recover(state.root)).status, "recovered");
    await assertCaptured(state, before);
    assert.equal(await fs.readFile(neighbor, "utf8"), "keep");
    for (const relative of state.managedPaths) assert.equal(calls.get(relative), 1);
    assert.equal((await observedCommitter(calls).recover(state.root)).status, "none");
    for (const relative of state.managedPaths) assert.equal(calls.get(relative), 1);
  });
}

test("interruption after native manifest advancement preserves quarantine and finishes recovery", async (t) => {
  const state = await setupConfirmed(t);
  const before = await managedBytes(state);
  const calls = new Map();
  let stopped = false;
  await assert.rejects(observedCommitter(calls, {
    manifestCheckpoint: async (name) => {
      if (name === "after_native_applied_before_record") {
        stopped = true;
        throw new Error("synthetic manifest record stop");
      }
    },
  }).removeManagedPage({ storageRoot: state.root, candidate: state.candidate }), /synthetic manifest record stop/);
  assert.equal(stopped, true);
  await assertCaptured(state, before);
  assert.equal((await observedCommitter(calls).recover(state.root)).status, "recovered");
  await assertCaptured(state, before);
  assert.equal((await observedCommitter(calls).recover(state.root)).status, "none");
  for (const relative of state.managedPaths) assert.equal(calls.get(relative), 1);
});

test("completed removal recovery retains empty directories and quarantine evidence", async (t) => {
  const state = await setupConfirmed(t);
  const before = await managedBytes(state);
  await state.storage.applyRemovalCandidate({ storageRoot: state.root, candidate: state.candidate });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    assert.equal((await createCommitter().recover(state.root)).status, "none");
    await assertCaptured(state, before);
    assert.deepEqual(await fs.readdir(path.join(state.root, "Removed", "assets")), []);
    assert.deepEqual(await fs.readdir(path.join(state.root, "Removed")), ["assets"]);
  }
});

test("manifest advances only after every managed active path is absent and captured", async (t) => {
  const state = await setupConfirmed(t, { assetCount: 2 });
  const before = await managedBytes(state);
  const manifestBefore = await readManifest(state.root);
  let observed = false;
  await createCommitter({
    safeCommitCheckpoint: async (name) => {
      if (name === "before_managed_manifest_publication") {
        observed = true;
        assert.deepEqual(await readManifest(state.root), manifestBefore);
        for (const relative of state.managedPaths) assert.equal(await exists(path.join(state.root, relative)), false);
        const directory = path.join(state.root, ".docnest", "quarantine");
        const captures = await Promise.all((await fs.readdir(directory)).map((file) => fs.readFile(path.join(directory, file))));
        for (const bytes of before) assert.ok(captures.some((capture) => capture.equals(bytes)));
      }
    },
  }).removeManagedPage({ storageRoot: state.root, candidate: state.candidate });
  assert.equal(observed, true);
  await assertCaptured(state, before);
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
  const result = await createCommitter().removeManagedPage({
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
    createStorage(),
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
    path.join(__dirname, "../../packages/sync-core/src/sync-engine.cjs"),
    "utf8",
  );
  assert.doesNotMatch(engineSource, /node:fs|\.rm\(|\.rename\(|unlink\(/);
});
