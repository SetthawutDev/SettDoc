const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const { SyncEngine, SYNC_MODES } = require("../../code/packages/sync-core/src/sync-engine.cjs");
const { createNormalizedPage } = require("../../code/packages/sync-core/src/normalized-page.cjs");
const { planHierarchyPaths } = require("../../code/packages/sync-core/src/hierarchy-path-planner.cjs");
const { planPageAssets } = require("../../code/packages/sync-core/src/asset-planner.cjs");
const { createAssetCandidate } = require("../../code/packages/sync-core/src/asset-candidate.cjs");
const { convertPageToCandidate } = require("../../code/packages/sync-core/src/markdown-converter.cjs");
const { AssetRetriever } = require("../../code/packages/sync-core/src/asset-retriever.cjs");

const { createCommitter, createStorage } = require("../helpers/native-storage.cjs");

const PROJECT_ID = "project-1";
const ROOT_ID = "root";
const FIXED_TIME = "2026-09-25T12:00:00.000Z";
const UPDATED_TIME = "2026-09-25T13:00:00.000Z";

async function temporaryStorage(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-sync-engine-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

function hierarchy(...pages) {
  return pages.length > 0 ? pages : [{ pageId: ROOT_ID, parentPageId: null, title: "Project" }];
}

function paragraph(id, text) {
  return { id, type: "paragraph", richText: [{ text }], children: [] };
}

function pageReference(id, targetPageId, label = "Page") {
  return { id, type: "page_reference", targetPageId, label, children: [] };
}

function image(id, name = "diagram.png") {
  return {
    id,
    type: "image",
    assetReference: { referenceId: id, name },
    caption: [{ text: "Diagram" }],
    children: [],
  };
}

function page(pageId, title, revision, blocks = [paragraph(`block-${pageId}`, title)]) {
  return createNormalizedPage({ pageId, title, blocks });
}

function pageRecord(pageId, title, revision, blocks) {
  return { normalized: page(pageId, title, revision, blocks), revision };
}

function canceledError() {
  return Object.assign(new Error("Canceled."), { code: "canceled" });
}

function fakeReader(records, options = {}) {
  const calls = { metadata: [], content: [] };
  const reader = {
    calls,
    async retrievePage(pageId, signal) {
      calls.metadata.push(pageId);
      if (signal?.aborted) throw canceledError();
      if (options.metadataErrors?.has(pageId)) throw options.metadataErrors.get(pageId);
      if (options.onMetadata) await options.onMetadata(pageId, signal);
      const record = records.get(pageId);
      if (!record) throw Object.assign(new Error("Missing."), { code: "inaccessible" });
      return { id: pageId, last_edited_time: record.revision };
    },
    async readPage(pageId, { signal } = {}) {
      calls.content.push(pageId);
      if (signal?.aborted) throw canceledError();
      if (options.contentErrors?.has(pageId)) throw options.contentErrors.get(pageId);
      const record = records.get(pageId);
      if (!record) throw Object.assign(new Error("Missing."), { code: "inaccessible" });
      return record.normalized;
    },
  };
  return reader;
}

function fakeDiscovery(nodes, options = {}) {
  const failures = options.failures || [];
  return {
    calls: 0,
    async discover(rootPageId, { signal } = {}) {
      this.calls += 1;
      if (options.onDiscover) await options.onDiscover(signal);
      return {
        rootPageId,
        nodes,
        complete: options.complete !== false,
        failures,
      };
    },
  };
}

function fakeAssets(options = {}) {
  const calls = [];
  return {
    calls,
    async retrieve(asset, { signal } = {}) {
      calls.push(asset.referenceId);
      if (signal?.aborted) throw canceledError();
      if (options.fail?.has(asset.referenceId)) {
        throw Object.assign(new Error("Asset failed."), { code: "retrieval_failed" });
      }
      return createAssetCandidate({
        referenceId: asset.referenceId,
        sourceBlockId: asset.sourceBlockId,
        targetRelativePath: asset.targetRelativePath,
        bytes: Buffer.from(`asset:${asset.referenceId}:${options.suffix || "v1"}`),
      });
    },
  };
}

function engineFor({ reader, discovery, assets, storage, clock = () => FIXED_TIME }) {
  return new SyncEngine({
    reader,
    hierarchyDiscovery: discovery,
    assetRetriever: assets || fakeAssets(),
    storage: storage || createStorage(),
    clock,
  });
}

async function seedProject(root, nodes, records, options = {}) {
  const storage = options.storage || createStorage();
  const plan = planHierarchyPaths({ pages: nodes });
  const content = [];
  for (const planned of plan.pages) {
    if (options.skip?.has(planned.pageId)) continue;
    const record = records.get(planned.pageId);
    const assetPlan = planPageAssets({
      page: record.normalized,
      pageRelativeMarkdownPath: planned.relativeMarkdownPath,
    });
    const candidate = convertPageToCandidate({
      projectId: PROJECT_ID,
      targetRelativePath: planned.relativeMarkdownPath,
      page: record.normalized,
      referenceContext: { pageTargets: plan.pageTargets, assetTargets: assetPlan.assetTargets },
    });
    const assetCandidates = assetPlan.assets.map((asset) => createAssetCandidate({
      referenceId: asset.referenceId,
      sourceBlockId: asset.sourceBlockId,
      targetRelativePath: asset.targetRelativePath,
      bytes: Buffer.from(`asset:${asset.referenceId}:seed`),
    }));
    await storage.commitBundle({ storageRoot: root, candidate, assetPlan, assetCandidates });
    content.push({
      pageId: planned.pageId,
      revision: record.revision,
      pageReferenceIds: collectReferences(record.normalized.blocks),
    });
  }
  await storage.saveProjectState({
    storageRoot: root,
    project: {
      projectId: PROJECT_ID,
      rootPageId: ROOT_ID,
      authoritativeHierarchy: nodes,
      content,
      lastSuccessfulSyncAt: options.lastSuccessfulSyncAt ?? FIXED_TIME,
      lastHierarchyDiscovery: options.lastHierarchyDiscovery
        ?? { completedAt: FIXED_TIME, complete: true },
      lastFullReconciliationAt: options.lastFullReconciliationAt ?? null,
    },
  });
  return { storage, plan };
}

function collectReferences(blocks, output = new Set()) {
  for (const block of blocks) {
    if (block.type === "page_reference") output.add(block.targetPageId);
    collectReferences(block.children || [], output);
  }
  return [...output].sort();
}

async function manifest(root) {
  return JSON.parse(await fs.readFile(path.join(root, ".docnest", "manifest.json"), "utf8"));
}

function manifestPage(value, pageId) {
  return value.pages.find((entry) => entry.projectId === PROJECT_ID && entry.pageId === pageId);
}

function projectState(value) {
  return value.projects.find((project) => project.projectId === PROJECT_ID);
}

function request(root, mode, signal) {
  return {
    projectId: PROJECT_ID,
    rootPageId: ROOT_ID,
    storageRoot: root,
    mode,
    ...(signal ? { signal } : {}),
  };
}

test("Incremental skips complete content retrieval for a valid unchanged page", async (t) => {
  const root = await temporaryStorage(t);
  const nodes = hierarchy();
  const records = new Map([[ROOT_ID, pageRecord(ROOT_ID, "Project", "r1")]]);
  await seedProject(root, nodes, records);
  const reader = fakeReader(records);

  const result = await engineFor({ reader }).run(request(root, SYNC_MODES.INCREMENTAL));

  assert.equal(result.outcome, "success");
  assert.deepEqual(reader.calls.metadata, [ROOT_ID]);
  assert.deepEqual(reader.calls.content, []);
  assert.equal(result.summary.unchanged, 1);
});

test("Incremental retrieves, converts, and safely commits a changed page", async (t) => {
  const root = await temporaryStorage(t);
  const nodes = hierarchy();
  const oldRecords = new Map([[ROOT_ID, pageRecord(ROOT_ID, "Project", "r1")]]);
  await seedProject(root, nodes, oldRecords);
  const records = new Map([[ROOT_ID, pageRecord(
    ROOT_ID,
    "Project",
    "r2",
    [paragraph("changed", "Changed body")],
  )]]);
  const reader = fakeReader(records);

  const result = await engineFor({ reader }).run(request(root, SYNC_MODES.INCREMENTAL));

  assert.equal(result.outcome, "success");
  assert.deepEqual(reader.calls.content, [ROOT_ID]);
  assert.match(await fs.readFile(path.join(root, "index.md"), "utf8"), /Changed body/);
  assert.equal(projectState(await manifest(root)).content[0].revision, "r2");
});

test("Incremental checks each known page independently of its parent", async (t) => {
  const root = await temporaryStorage(t);
  const nodes = hierarchy(
    { pageId: ROOT_ID, parentPageId: null, title: "Project" },
    { pageId: "child", parentPageId: ROOT_ID, title: "Child" },
  );
  const seeded = new Map([
    [ROOT_ID, pageRecord(ROOT_ID, "Project", "root-r1")],
    ["child", pageRecord("child", "Child", "child-r1")],
  ]);
  await seedProject(root, nodes, seeded);
  const current = new Map([
    [ROOT_ID, seeded.get(ROOT_ID)],
    ["child", pageRecord("child", "Child", "child-r2", [paragraph("new", "New")])],
  ]);
  const reader = fakeReader(current);

  const result = await engineFor({ reader }).run(request(root, SYNC_MODES.INCREMENTAL));

  assert.deepEqual(reader.calls.metadata, ["child", ROOT_ID]);
  assert.deepEqual(reader.calls.content, ["child"]);
  assert.equal(result.summary.unchanged, 1);
  assert.equal(result.summary.committed, 1);
});

test("Incremental preserves an inaccessible page and continues", async (t) => {
  const root = await temporaryStorage(t);
  const nodes = hierarchy(
    { pageId: ROOT_ID, parentPageId: null, title: "Project" },
    { pageId: "child", parentPageId: ROOT_ID, title: "Child" },
  );
  const records = new Map([
    [ROOT_ID, pageRecord(ROOT_ID, "Project", "r1")],
    ["child", pageRecord("child", "Child", "r1")],
  ]);
  const seeded = await seedProject(root, nodes, records);
  const childPath = seeded.plan.pageTargets.child;
  const before = await fs.readFile(path.join(root, childPath), "utf8");
  const errors = new Map([["child", Object.assign(new Error("Denied."), { code: "inaccessible" })]]);

  const result = await engineFor({ reader: fakeReader(records, { metadataErrors: errors }) })
    .run(request(root, SYNC_MODES.INCREMENTAL));

  assert.equal(result.outcome, "partial_success");
  assert.equal(result.summary.inaccessible, 1);
  assert.equal(await fs.readFile(path.join(root, childPath), "utf8"), before);
  assert.deepEqual(result.removalCandidates, []);
});

test("one page failure does not stop unrelated Incremental pages", async (t) => {
  const root = await temporaryStorage(t);
  const nodes = hierarchy(
    { pageId: ROOT_ID, parentPageId: null, title: "Project" },
    { pageId: "a", parentPageId: ROOT_ID, title: "A" },
    { pageId: "b", parentPageId: ROOT_ID, title: "B" },
    { pageId: "d", parentPageId: ROOT_ID, title: "D" },
  );
  const seeded = new Map(nodes.map((node) => [node.pageId, pageRecord(node.pageId, node.title, "r1")]));
  await seedProject(root, nodes, seeded);
  const current = new Map(nodes.map((node) => [
    node.pageId,
    pageRecord(node.pageId, node.title, node.pageId === ROOT_ID ? "r1" : "r2", [
      paragraph(`new-${node.pageId}`, `updated ${node.pageId}`),
    ]),
  ]));
  const contentErrors = new Map([["b", Object.assign(new Error("Bad page."), { code: "malformed_response" })]]);
  const reader = fakeReader(current, { contentErrors });

  const result = await engineFor({ reader }).run(request(root, SYNC_MODES.INCREMENTAL));

  assert.equal(result.outcome, "partial_success");
  assert.equal(result.summary.committed, 2);
  assert.equal(result.summary.failed, 1);
  assert.deepEqual(reader.calls.content, ["a", "b", "d"]);
});

test("Incremental never produces removal candidates", async (t) => {
  const root = await temporaryStorage(t);
  const records = new Map([[ROOT_ID, pageRecord(ROOT_ID, "Project", "r1")]]);
  await seedProject(root, hierarchy(), records);
  const result = await engineFor({ reader: fakeReader(records) })
    .run(request(root, SYNC_MODES.INCREMENTAL));
  assert.deepEqual(result.removalCandidates, []);
  assert.equal(result.summary.removalCandidates, 0);
});

test("successful Incremental advances only lastSuccessfulSyncAt", async (t) => {
  const root = await temporaryStorage(t);
  const nodes = hierarchy();
  const records = new Map([[ROOT_ID, pageRecord(ROOT_ID, "Project", "r1")]]);
  await seedProject(root, nodes, records, { lastFullReconciliationAt: FIXED_TIME });

  const result = await engineFor({ reader: fakeReader(records), clock: () => UPDATED_TIME })
    .run(request(root, SYNC_MODES.INCREMENTAL));
  const state = projectState(await manifest(root));

  assert.equal(result.outcome, "success");
  assert.equal(state.lastSuccessfulSyncAt, UPDATED_TIME);
  assert.deepEqual(state.lastHierarchyDiscovery, { completedAt: FIXED_TIME, complete: true });
  assert.equal(state.lastFullReconciliationAt, FIXED_TIME);
});

test("successful Refresh Hierarchy advances hierarchy time but not ordinary sync time", async (t) => {
  const root = await temporaryStorage(t);
  const nodes = hierarchy();
  const records = new Map([[ROOT_ID, pageRecord(ROOT_ID, "Project", "r1")]]);
  await seedProject(root, nodes, records, { lastFullReconciliationAt: FIXED_TIME });

  const result = await engineFor({
    reader: fakeReader(records),
    discovery: fakeDiscovery(nodes),
    clock: () => UPDATED_TIME,
  }).run(request(root, SYNC_MODES.REFRESH_HIERARCHY));
  const state = projectState(await manifest(root));

  assert.equal(result.outcome, "success");
  assert.equal(state.lastSuccessfulSyncAt, FIXED_TIME);
  assert.deepEqual(state.lastHierarchyDiscovery, { completedAt: UPDATED_TIME, complete: true });
  assert.equal(state.lastFullReconciliationAt, FIXED_TIME);
});

test("successful Full advances sync, hierarchy, and Full timestamps", async (t) => {
  const root = await temporaryStorage(t);
  const nodes = hierarchy();
  const records = new Map([[ROOT_ID, pageRecord(ROOT_ID, "Project", "r1")]]);
  await seedProject(root, nodes, records, { lastFullReconciliationAt: FIXED_TIME });

  const result = await engineFor({
    reader: fakeReader(records),
    discovery: fakeDiscovery(nodes),
    clock: () => UPDATED_TIME,
  }).run(request(root, SYNC_MODES.FULL));
  const state = projectState(await manifest(root));

  assert.equal(result.outcome, "success");
  assert.equal(state.lastSuccessfulSyncAt, UPDATED_TIME);
  assert.deepEqual(state.lastHierarchyDiscovery, { completedAt: UPDATED_TIME, complete: true });
  assert.equal(state.lastFullReconciliationAt, UPDATED_TIME);
});

test("Refresh Hierarchy discovers and commits a new page", async (t) => {
  const root = await temporaryStorage(t);
  const oldNodes = hierarchy();
  const records = new Map([
    [ROOT_ID, pageRecord(ROOT_ID, "Project", "r1")],
    ["new", pageRecord("new", "New", "n1")],
  ]);
  await seedProject(root, oldNodes, new Map([[ROOT_ID, records.get(ROOT_ID)]]));
  const nodes = hierarchy(
    oldNodes[0],
    { pageId: "new", parentPageId: ROOT_ID, title: "New" },
  );
  const result = await engineFor({ reader: fakeReader(records), discovery: fakeDiscovery(nodes) })
    .run(request(root, SYNC_MODES.REFRESH_HIERARCHY));

  assert.equal(result.outcome, "success");
  assert.equal(result.pages.find((item) => item.pageId === "new").classification, "new");
  assert.ok(manifestPage(await manifest(root), "new"));
});

test("Refresh Hierarchy recognizes a title change by stable ID and safely relocates", async (t) => {
  const root = await temporaryStorage(t);
  const oldNodes = hierarchy(
    { pageId: ROOT_ID, parentPageId: null, title: "Project" },
    { pageId: "page-1", parentPageId: ROOT_ID, title: "Old" },
  );
  const records = new Map([
    [ROOT_ID, pageRecord(ROOT_ID, "Project", "r1")],
    ["page-1", pageRecord("page-1", "New", "r1")],
  ]);
  const seeded = await seedProject(root, oldNodes, records);
  const oldPath = seeded.plan.pageTargets["page-1"];
  const newNodes = hierarchy(oldNodes[0], { ...oldNodes[1], title: "New" });
  const reader = fakeReader(records);

  const result = await engineFor({ reader, discovery: fakeDiscovery(newNodes) })
    .run(request(root, SYNC_MODES.REFRESH_HIERARCHY));

  const entry = manifestPage(await manifest(root), "page-1");
  assert.equal(result.pages.find((item) => item.pageId === "page-1").status, "relocated");
  assert.equal(entry.targetRelativePath, "New/index.md");
  await assert.rejects(fs.access(path.join(root, oldPath)));
  assert.deepEqual(reader.calls.content, []);
});

test("Refresh Hierarchy parent movement changes descendant paths", async (t) => {
  const root = await temporaryStorage(t);
  const oldNodes = hierarchy(
    { pageId: ROOT_ID, parentPageId: null, title: "Project" },
    { pageId: "left", parentPageId: ROOT_ID, title: "Left" },
    { pageId: "right", parentPageId: ROOT_ID, title: "Right" },
    { pageId: "child", parentPageId: "left", title: "Child" },
    { pageId: "grand", parentPageId: "child", title: "Grand" },
  );
  const records = new Map(oldNodes.map((node) => [node.pageId, pageRecord(node.pageId, node.title, "r1")]));
  await seedProject(root, oldNodes, records);
  const newNodes = oldNodes.map((node) => node.pageId === "child"
    ? { ...node, parentPageId: "right" }
    : node);
  const result = await engineFor({ reader: fakeReader(records), discovery: fakeDiscovery(newNodes) })
    .run(request(root, SYNC_MODES.REFRESH_HIERARCHY));
  const value = await manifest(root);

  assert.equal(manifestPage(value, "child").targetRelativePath, "Right/Child/index.md");
  assert.equal(manifestPage(value, "grand").targetRelativePath, "Right/Child/Grand/index.md");
  assert.equal(result.summary.relocated, 2);
});

test("Refresh Hierarchy does not retrieve unchanged content unnecessarily", async (t) => {
  const root = await temporaryStorage(t);
  const nodes = hierarchy();
  const records = new Map([[ROOT_ID, pageRecord(ROOT_ID, "Project", "r1")]]);
  await seedProject(root, nodes, records);
  const reader = fakeReader(records);
  await engineFor({ reader, discovery: fakeDiscovery(nodes) })
    .run(request(root, SYNC_MODES.REFRESH_HIERARCHY));
  assert.deepEqual(reader.calls.content, []);
});

test("incomplete hierarchy discovery preserves prior authoritative hierarchy", async (t) => {
  const root = await temporaryStorage(t);
  const nodes = hierarchy(
    { pageId: ROOT_ID, parentPageId: null, title: "Project" },
    { pageId: "known", parentPageId: ROOT_ID, title: "Known" },
  );
  const records = new Map(nodes.map((node) => [node.pageId, pageRecord(node.pageId, node.title, "r1")]));
  await seedProject(root, nodes, records);
  const incomplete = fakeDiscovery([nodes[0]], {
    complete: false,
    failures: [{ code: "inaccessible", pageId: "known", parentPageId: ROOT_ID, stage: "page_metadata" }],
  });

  const result = await engineFor({ reader: fakeReader(records), discovery: incomplete })
    .run(request(root, SYNC_MODES.REFRESH_HIERARCHY));
  const state = projectState(await manifest(root));

  assert.equal(result.outcome, "partial_success");
  assert.deepEqual(state.authoritativeHierarchy, [...nodes].sort((a, b) => a.pageId.localeCompare(b.pageId)));
  assert.deepEqual(state.lastHierarchyDiscovery, { completedAt: FIXED_TIME, complete: true });
  assert.deepEqual(result.removalCandidates, []);
});

test("incomplete discovery can process safe positive additions without making them authoritative", async (t) => {
  const root = await temporaryStorage(t);
  const prior = hierarchy();
  const records = new Map([
    [ROOT_ID, pageRecord(ROOT_ID, "Project", "r1")],
    ["positive", pageRecord("positive", "Positive", "p1")],
  ]);
  await seedProject(root, prior, new Map([[ROOT_ID, records.get(ROOT_ID)]]));
  const positive = { pageId: "positive", parentPageId: ROOT_ID, title: "Positive" };
  const discovery = fakeDiscovery([prior[0], positive], {
    complete: false,
    failures: [{ code: "temporary_failure", pageId: "unknown", parentPageId: ROOT_ID, stage: "block_traversal" }],
  });

  const result = await engineFor({ reader: fakeReader(records), discovery })
    .run(request(root, SYNC_MODES.REFRESH_HIERARCHY));
  const value = await manifest(root);

  assert.ok(manifestPage(value, "positive"));
  assert.deepEqual(projectState(value).authoritativeHierarchy, prior);
  assert.deepEqual(result.removalCandidates, []);
});

test("complete Refresh Hierarchy records structural absence but emits no confirmed removal", async (t) => {
  const root = await temporaryStorage(t);
  const oldNodes = hierarchy(
    { pageId: ROOT_ID, parentPageId: null, title: "Project" },
    { pageId: "absent", parentPageId: ROOT_ID, title: "Absent" },
  );
  const records = new Map(oldNodes.map((node) => [node.pageId, pageRecord(node.pageId, node.title, "r1")]));
  const seeded = await seedProject(root, oldNodes, records);
  const result = await engineFor({
    reader: fakeReader(new Map([[ROOT_ID, records.get(ROOT_ID)]])),
    discovery: fakeDiscovery([oldNodes[0]]),
  }).run(request(root, SYNC_MODES.REFRESH_HIERARCHY));
  const value = await manifest(root);

  assert.equal(result.outcome, "success");
  assert.deepEqual(result.removalCandidates, []);
  assert.deepEqual(projectState(value).authoritativeHierarchy, [oldNodes[0]]);
  await fs.access(path.join(root, seeded.plan.pageTargets.absent));
});

test("successful complete Full reconciles every discovered page", async (t) => {
  const root = await temporaryStorage(t);
  const nodes = hierarchy(
    { pageId: ROOT_ID, parentPageId: null, title: "Project" },
    { pageId: "child", parentPageId: ROOT_ID, title: "Child" },
  );
  const records = new Map(nodes.map((node) => [node.pageId, pageRecord(node.pageId, node.title, "r1")]));
  const result = await engineFor({ reader: fakeReader(records), discovery: fakeDiscovery(nodes) })
    .run(request(root, SYNC_MODES.FULL));

  assert.equal(result.outcome, "success");
  assert.equal(result.summary.examined, 2);
  assert.equal(result.summary.committed, 2);
  assert.equal(projectState(await manifest(root)).lastFullReconciliationAt, FIXED_TIME);
});

test("successful complete Full confirms an absent committed page without deleting it", async (t) => {
  const root = await temporaryStorage(t);
  const oldNodes = hierarchy(
    { pageId: ROOT_ID, parentPageId: null, title: "Project" },
    { pageId: "absent", parentPageId: ROOT_ID, title: "Absent" },
  );
  const records = new Map(oldNodes.map((node) => [node.pageId, pageRecord(node.pageId, node.title, "r1")]));
  const seeded = await seedProject(root, oldNodes, records);
  const absentPath = seeded.plan.pageTargets.absent;
  const result = await engineFor({
    reader: fakeReader(new Map([[ROOT_ID, records.get(ROOT_ID)]])),
    discovery: fakeDiscovery([oldNodes[0]]),
  }).run(request(root, SYNC_MODES.FULL));

  assert.equal(result.outcome, "success");
  assert.equal(result.removalCandidates.length, 1);
  assert.equal(result.removalCandidates[0].pageId, "absent");
  assert.equal(result.removalCandidates[0].priorManagedPath, absentPath);
  await fs.access(path.join(root, absentPath));
  assert.ok(manifestPage(await manifest(root), "absent"));
});

for (const [name, failure] of [
  ["failed branch", { code: "temporary_failure", stage: "block_traversal" }],
  ["pagination failure", { code: "malformed_response", stage: "block_traversal" }],
  ["inaccessible hierarchy branch", { code: "inaccessible", stage: "page_metadata" }],
]) {
  test(`${name} suppresses all Full removal confirmation`, async (t) => {
    const root = await temporaryStorage(t);
    const oldNodes = hierarchy(
      { pageId: ROOT_ID, parentPageId: null, title: "Project" },
      { pageId: "known", parentPageId: ROOT_ID, title: "Known" },
    );
    const records = new Map(oldNodes.map((node) => [node.pageId, pageRecord(node.pageId, node.title, "r1")]));
    await seedProject(root, oldNodes, records);
    const discovery = fakeDiscovery([oldNodes[0]], {
      complete: false,
      failures: [{ ...failure, pageId: "known", parentPageId: ROOT_ID }],
    });
    const result = await engineFor({ reader: fakeReader(records), discovery })
      .run(request(root, SYNC_MODES.FULL));
    assert.deepEqual(result.removalCandidates, []);
    assert.equal(result.summary.removalCandidates, 0);
  });
}

test("a complete Full run with a page-processing failure confirms no removals", async (t) => {
  const root = await temporaryStorage(t);
  const oldNodes = hierarchy(
    { pageId: ROOT_ID, parentPageId: null, title: "Project" },
    { pageId: "present", parentPageId: ROOT_ID, title: "Present" },
    { pageId: "absent", parentPageId: ROOT_ID, title: "Absent" },
  );
  const seeded = new Map(oldNodes.map((node) => [node.pageId, pageRecord(node.pageId, node.title, "r1")]));
  await seedProject(root, oldNodes, seeded);
  const currentNodes = oldNodes.filter((node) => node.pageId !== "absent");
  const current = new Map([
    [ROOT_ID, seeded.get(ROOT_ID)],
    ["present", pageRecord("present", "Present", "r2")],
  ]);
  const result = await engineFor({
    reader: fakeReader(current, {
      contentErrors: new Map([["present", Object.assign(new Error("Failed."), { code: "temporary_failure" })]]),
    }),
    discovery: fakeDiscovery(currentNodes),
  }).run(request(root, SYNC_MODES.FULL));

  assert.equal(result.outcome, "partial_success");
  assert.deepEqual(result.removalCandidates, []);
  assert.equal(projectState(await manifest(root)).lastFullReconciliationAt, null);
});

test("cancellation stops new page work and suppresses Full removal confirmation", async (t) => {
  const root = await temporaryStorage(t);
  const oldNodes = hierarchy(
    { pageId: ROOT_ID, parentPageId: null, title: "Project" },
    { pageId: "child", parentPageId: ROOT_ID, title: "Child" },
    { pageId: "absent", parentPageId: ROOT_ID, title: "Absent" },
  );
  const records = new Map(oldNodes.map((node) => [node.pageId, pageRecord(node.pageId, node.title, "r1")]));
  await seedProject(root, oldNodes, records);
  const nodes = oldNodes.filter((node) => node.pageId !== "absent");
  const controller = new AbortController();
  const reader = fakeReader(records, {
    async onMetadata(pageId) {
      if (pageId === "child") controller.abort();
    },
  });
  const result = await engineFor({ reader, discovery: fakeDiscovery(nodes) })
    .run(request(root, SYNC_MODES.FULL, controller.signal));

  assert.equal(result.outcome, "canceled");
  assert.deepEqual(result.removalCandidates, []);
  assert.deepEqual(reader.calls.content, []);
});

test("a changed page reuses a valid committed asset without downloading it", async (t) => {
  const root = await temporaryStorage(t);
  const nodes = hierarchy();
  const oldRecords = new Map([[ROOT_ID, pageRecord(ROOT_ID, "Project", "r1", [image("asset-block")])]]);
  await seedProject(root, nodes, oldRecords);
  const current = new Map([[ROOT_ID, pageRecord(ROOT_ID, "Project", "r2", [
    paragraph("new-text", "Changed text"),
    image("asset-block"),
  ])]]);
  const assets = fakeAssets();

  const result = await engineFor({ reader: fakeReader(current), assets })
    .run(request(root, SYNC_MODES.INCREMENTAL));

  assert.equal(result.outcome, "success");
  assert.deepEqual(assets.calls, []);
  assert.deepEqual(
    await fs.readFile(path.join(root, "assets", "diagram.png")),
    Buffer.from("asset:asset-block:seed"),
  );
});

test("page assets use Asset Retriever, final reference context, and Safe Commit", async (t) => {
  const root = await temporaryStorage(t);
  const nodes = hierarchy();
  const records = new Map([[ROOT_ID, pageRecord(
    ROOT_ID,
    "Project",
    "r1",
    [image("asset-block", "private diagram.png")],
  )]]);
  const notionCalls = [];
  const downloadCalls = [];
  const assets = new AssetRetriever({
    maxRetries: 0,
    notionApi: {
      async retrieveBlock({ blockId }) {
        notionCalls.push(blockId);
        return {
          id: blockId,
          type: "image",
          image: { type: "file", file: { url: "https://signed.invalid/private" } },
        };
      },
    },
    download: {
      async download({ url }) {
        downloadCalls.push(url);
        return { bytes: Buffer.from("downloaded bytes") };
      },
    },
  });
  const result = await engineFor({
    reader: fakeReader(records),
    discovery: fakeDiscovery(nodes),
    assets,
  }).run(request(root, SYNC_MODES.FULL));
  const value = await manifest(root);
  const entry = manifestPage(value, ROOT_ID);
  const markdown = await fs.readFile(path.join(root, entry.targetRelativePath), "utf8");

  assert.equal(result.outcome, "success");
  assert.deepEqual(notionCalls, ["asset-block"]);
  assert.equal(downloadCalls.length, 1);
  assert.match(markdown, /assets\/private%20diagram\.png/);
  assert.equal(createHash("sha256").update(markdown).digest("hex"), entry.generatedHash);
  assert.equal(entry.sourceMap.markdownHash, entry.generatedHash);
  assert.deepEqual(
    await fs.readFile(path.join(root, entry.assets.find((asset) => asset.required).targetRelativePath)),
    Buffer.from("downloaded bytes"),
  );
});

test("page references use the final hierarchy plan before candidate hashing", async (t) => {
  const root = await temporaryStorage(t);
  const nodes = hierarchy(
    { pageId: ROOT_ID, parentPageId: null, title: "Project" },
    { pageId: "child", parentPageId: ROOT_ID, title: "Child" },
  );
  const records = new Map([
    [ROOT_ID, pageRecord(ROOT_ID, "Project", "r1", [pageReference("ref", "child", "Child")])],
    ["child", pageRecord("child", "Child", "r1")],
  ]);
  const result = await engineFor({ reader: fakeReader(records), discovery: fakeDiscovery(nodes) })
    .run(request(root, SYNC_MODES.FULL));
  const entry = manifestPage(await manifest(root), ROOT_ID);
  const markdown = await fs.readFile(path.join(root, entry.targetRelativePath), "utf8");

  assert.equal(result.outcome, "success");
  assert.match(markdown, /\[Child\]\(Child\/index\.md\)/);
  assert.equal(createHash("sha256").update(markdown).digest("hex"), entry.generatedHash);
  assert.equal(entry.sourceMap.markdownHash, entry.generatedHash);
});

test("required asset failure preserves the prior page bundle", async (t) => {
  const root = await temporaryStorage(t);
  const nodes = hierarchy();
  const oldRecords = new Map([[ROOT_ID, pageRecord(ROOT_ID, "Project", "r1", [image("asset-block")])]]);
  await seedProject(root, nodes, oldRecords);
  const beforeManifest = await manifest(root);
  const beforePage = await fs.readFile(path.join(root, "index.md"), "utf8");
  const current = new Map([[ROOT_ID, pageRecord(ROOT_ID, "Project", "r2", [
    paragraph("changed", "Changed"),
    image("asset-block-new"),
  ])]]);
  const result = await engineFor({
    reader: fakeReader(current),
    assets: fakeAssets({ fail: new Set(["asset-block-new"]) }),
  }).run(request(root, SYNC_MODES.INCREMENTAL));

  assert.equal(result.outcome, "failed");
  assert.equal(await fs.readFile(path.join(root, "index.md"), "utf8"), beforePage);
  assert.equal(manifestPage(await manifest(root), ROOT_ID).generatedHash,
    manifestPage(beforeManifest, ROOT_ID).generatedHash);
  assert.equal(projectState(await manifest(root)).content[0].revision, "r1");
});

test("local conflict is reported without overwrite and unrelated pages continue", async (t) => {
  const root = await temporaryStorage(t);
  const nodes = hierarchy(
    { pageId: ROOT_ID, parentPageId: null, title: "Project" },
    { pageId: "child", parentPageId: ROOT_ID, title: "Child" },
  );
  const seededRecords = new Map(nodes.map((node) => [node.pageId, pageRecord(node.pageId, node.title, "r1")]));
  const seeded = await seedProject(root, nodes, seededRecords);
  await fs.writeFile(path.join(root, seeded.plan.pageTargets.child), "# Local edit\n");
  const current = new Map(nodes.map((node) => [node.pageId, pageRecord(
    node.pageId,
    node.title,
    "r2",
    [paragraph(`changed-${node.pageId}`, `Changed ${node.pageId}`)],
  )]));
  const result = await engineFor({ reader: fakeReader(current) })
    .run(request(root, SYNC_MODES.INCREMENTAL));

  assert.equal(result.outcome, "partial_success");
  assert.equal(result.summary.conflicted, 1);
  assert.equal(result.summary.committed, 1);
  assert.equal(await fs.readFile(path.join(root, seeded.plan.pageTargets.child), "utf8"), "# Local edit\n");
});

test("Safe Commit failure prevents content revision advancement", async (t) => {
  const root = await temporaryStorage(t);
  const nodes = hierarchy();
  const oldRecords = new Map([[ROOT_ID, pageRecord(ROOT_ID, "Project", "r1")]]);
  const seeded = await seedProject(root, nodes, oldRecords);
  const failingStorage = Object.create(seeded.storage);
  failingStorage.commitBundle = async () => {
    throw Object.assign(new Error("Commit failed."), { code: "ACTIVATION_FAILED" });
  };
  const current = new Map([[ROOT_ID, pageRecord(ROOT_ID, "Project", "r2")]]);
  const result = await engineFor({ reader: fakeReader(current), storage: failingStorage })
    .run(request(root, SYNC_MODES.INCREMENTAL));

  assert.equal(result.outcome, "failed");
  assert.equal(projectState(await manifest(root)).content[0].revision, "r1");
});

for (const code of ["EACCES", "EROFS"]) test(`REL-03 detected ${code} preserves the existing page and exposes safe recovery evidence`, async (t) => {
  const root = await temporaryStorage(t), nodes = hierarchy();
  const seeded = await seedProject(root, nodes, new Map([[ROOT_ID, pageRecord(ROOT_ID, "Project", "r1")]]));
  const before = await fs.readFile(path.join(root, "index.md"));
  const failingStorage = Object.create(seeded.storage);
  failingStorage.commitBundle = async () => { throw Object.assign(new Error("PRIVATE storage details"), { code }); };
  const result = await engineFor({ reader: fakeReader(new Map([[ROOT_ID, pageRecord(ROOT_ID, "Project", "r2")]])), storage: failingStorage })
    .run(request(root, SYNC_MODES.INCREMENTAL));
  const issues = require("../../code/packages/shared-contracts/src/sync-issues.cjs").issuesFromResult(result);
  assert.equal(result.summary.failed, 1);
  assert.equal(issues[0].code, code === "EACCES" ? "STORAGE_PERMISSION_DENIED" : "STORAGE_WRITE_FAILED");
  assert.deepEqual(await fs.readFile(path.join(root, "index.md")), before);
  assert.equal(projectState(await manifest(root)).content[0].revision, "r1");
  assert.doesNotMatch(JSON.stringify(issues), /PRIVATE|systemError|stack/);
});

test("cancellation during Safe Commit lets the commit reach safety and returns canceled", async (t) => {
  const root = await temporaryStorage(t);
  const nodes = hierarchy();
  const oldRecords = new Map([[ROOT_ID, pageRecord(ROOT_ID, "Project", "r1")]]);
  const seeded = await seedProject(root, nodes, oldRecords);
  const controller = new AbortController();
  const storage = Object.create(seeded.storage);
  storage.commitBundle = async (input) => {
    controller.abort();
    return seeded.storage.commitBundle(input);
  };
  const current = new Map([[ROOT_ID, pageRecord(
    ROOT_ID,
    "Project",
    "r2",
    [paragraph("changed", "Committed before stop")],
  )]]);

  const result = await engineFor({ reader: fakeReader(current), storage })
    .run(request(root, SYNC_MODES.INCREMENTAL, controller.signal));

  assert.equal(result.outcome, "canceled");
  assert.equal(result.summary.committed, 1);
  assert.match(await fs.readFile(path.join(root, "index.md"), "utf8"), /Committed before stop/);
  assert.equal(projectState(await manifest(root)).content[0].revision, "r2");
});

test("interruption before native relocation preserves the prior committed path", async (t) => {
  const root = await temporaryStorage(t);
  const nodes = hierarchy(
    { pageId: ROOT_ID, parentPageId: null, title: "Project" },
    { pageId: "page-1", parentPageId: ROOT_ID, title: "Old" },
  );
  const records = new Map(nodes.map((node) => [node.pageId, pageRecord(node.pageId, node.title, "r1")]));
  const seeded = await seedProject(root, nodes, records);
  const resolvedRoot = await fs.realpath(root);
  const newTarget = path.join(resolvedRoot, "New", "index.md");
  let failed = false;
  const storage = createStorage({ committer: createCommitter({
    safeCommitCheckpoint: async (name, context) => {
      if (!failed && name === "before_managed_mutation" && context.operation === "relocation") {
        failed = true;
        throw Object.assign(new Error("Synthetic relocation failure."), { code: "EIO" });
      }
    },
  }) });
  const renamed = nodes.map((node) => node.pageId === "page-1" ? { ...node, title: "New" } : node);
  const result = await engineFor({
    reader: fakeReader(records),
    discovery: fakeDiscovery(renamed),
    storage,
  }).run(request(root, SYNC_MODES.REFRESH_HIERARCHY));

  assert.equal(failed, true);
  assert.equal(result.outcome, "partial_success");
  assert.equal(manifestPage(await manifest(root), "page-1").targetRelativePath,
    seeded.plan.pageTargets["page-1"]);
  await fs.access(path.join(root, seeded.plan.pageTargets["page-1"]));
  await assert.rejects(fs.access(newTarget));
});

test("mixed successful and failed page work produces partial_success with safe counts", async (t) => {
  const root = await temporaryStorage(t);
  const nodes = hierarchy(
    { pageId: ROOT_ID, parentPageId: null, title: "Private Project Title" },
    { pageId: "child", parentPageId: ROOT_ID, title: "Private Child Title" },
  );
  const seeded = new Map(nodes.map((node) => [node.pageId, pageRecord(node.pageId, node.title, "r1")]));
  await seedProject(root, nodes, seeded);
  const current = new Map([
    [ROOT_ID, pageRecord(ROOT_ID, "Private Project Title", "r1")],
    ["child", pageRecord("child", "Private Child Title", "r2")],
  ]);
  const result = await engineFor({
    reader: fakeReader(current, {
      contentErrors: new Map([["child", Object.assign(new Error("Private body"), { code: "malformed_response" })]]),
    }),
  }).run(request(root, SYNC_MODES.INCREMENTAL));

  assert.equal(result.outcome, "partial_success");
  assert.deepEqual(result.summary, {
    examined: 2,
    unchanged: 1,
    committed: 0,
    relocated: 0,
    conflicted: 0,
    failed: 1,
    inaccessible: 0,
    removalCandidates: 0,
  });
  const serialized = JSON.stringify(result);
  assert.doesNotMatch(serialized, /Private Project Title|Private Child Title|Private body/);
});

test("a total operational page failure produces failed", async (t) => {
  const root = await temporaryStorage(t);
  const records = new Map([[ROOT_ID, pageRecord(ROOT_ID, "Project", "r1")]]);
  await seedProject(root, hierarchy(), records);
  const errors = new Map([[ROOT_ID, Object.assign(new Error("Offline."), { code: "temporary_failure" })]]);
  const result = await engineFor({ reader: fakeReader(records, { metadataErrors: errors }) })
    .run(request(root, SYNC_MODES.INCREMENTAL));
  assert.equal(result.outcome, "failed");
});

test("one writer per storage root is enforced", async (t) => {
  const root = await temporaryStorage(t);
  const records = new Map([[ROOT_ID, pageRecord(ROOT_ID, "Project", "r1")]]);
  await seedProject(root, hierarchy(), records);
  let release;
  let entered;
  const enteredPromise = new Promise((resolve) => { entered = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  const firstReader = fakeReader(records, {
    async onMetadata() {
      entered();
      await gate;
    },
  });
  const first = engineFor({ reader: firstReader }).run(request(root, SYNC_MODES.INCREMENTAL));
  await enteredPromise;
  const second = await engineFor({ reader: fakeReader(records) })
    .run(request(root, SYNC_MODES.INCREMENTAL));
  release();
  const firstResult = await first;

  assert.equal(firstResult.outcome, "success");
  assert.equal(second.outcome, "failed");
  assert.equal(second.failures[0].category, "ACTIVE_WRITER");
});

test("repeated identical runs are deterministic apart from no private data", async (t) => {
  const root = await temporaryStorage(t);
  const records = new Map([[ROOT_ID, pageRecord(ROOT_ID, "Project", "r1")]]);
  await seedProject(root, hierarchy(), records);
  const engine = engineFor({ reader: fakeReader(records) });
  const first = await engine.run(request(root, SYNC_MODES.INCREMENTAL));
  const second = await engine.run(request(root, SYNC_MODES.INCREMENTAL));
  assert.deepEqual(first, second);
});

test("sync-core performs no direct filesystem writes or Notion mutations", async () => {
  const source = await fs.readFile(
    path.join(__dirname, "../../code/packages/sync-core/src/sync-engine.cjs"),
    "utf8",
  );
  assert.doesNotMatch(source, /node:fs|writeFile|rename\(|rm\(/);
  assert.doesNotMatch(source, /pages\.(create|update)|blocks\.(delete|update)|archived\s*:/);
});

test("routine coordinator reuses the engine for first, incremental, hierarchy and full runs", async (t) => {
  const { createDesktopSyncCoordinator } = require("../../code/apps/desktop/main/src/sync-coordinator.cjs");
  const { memoryLatestRuns } = require("../helpers/memory-latest-runs.cjs");
  const { SCHEDULER_INTERVALS } = require("../../code/packages/sync-core/src/sync-scheduler.cjs");
  const root = await temporaryStorage(t);
  const storage = createStorage();
  let now = Date.parse(FIXED_TIME);
  let nodes = hierarchy(
    { pageId: ROOT_ID, parentPageId: null, title: "Project" },
    { pageId: "child", parentPageId: ROOT_ID, title: "Child" },
  );
  const records = new Map([
    [ROOT_ID, pageRecord(ROOT_ID, "Project", FIXED_TIME)],
    ["child", pageRecord("child", "Child", FIXED_TIME)],
  ]);
  const reader = fakeReader(records);
  let discoveries = 0;
  let removals = 0;
  const modes = [];
  const engine = engineFor({ reader, storage, clock: () => new Date(now).toISOString(), discovery: {
    async discover() { discoveries += 1; return { rootPageId: ROOT_ID, nodes, complete: true, failures: [] }; },
  } });
  const settings = { connection: { status: "connected" }, mainFolder: path.dirname(root), globallyPaused: false,
    projects: [{ rootPageId: ROOT_ID, relativeMirrorFolder: path.basename(root), paused: false }] };
  const coordinator = createDesktopSyncCoordinator({
    stateDirectory: root,
    latestRunRepository: memoryLatestRuns(),
    repository: { load: async () => settings, getProject: async () => settings.projects[0] },
    schedulerOptions: { clock: () => now },
    runtime: {
      async getCommittedState() { return (await storage.load({ storageRoot: root, projectId: ROOT_ID, rootPageId: ROOT_ID })).project; },
      runProject(input) {
        modes.push(input.mode);
        return engine.run({ ...input, projectId: ROOT_ID, rootPageId: ROOT_ID, storageRoot: root });
      },
      applyRemovalCandidate(_key, candidate) { removals += 1; return storage.applyRemovalCandidate({ storageRoot: root, candidate }); },
    },
  });
  assert.equal((await coordinator.requestSync(ROOT_ID)).outcome, "success");
  assert.deepEqual(reader.calls.content, ["child", ROOT_ID]);
  assert.equal(discoveries, 1);
  reader.calls.content.length = 0;
  reader.calls.metadata.length = 0;
  assert.equal((await coordinator.requestSync(ROOT_ID)).outcome, "success");
  assert.deepEqual(reader.calls.content, []);
  assert.deepEqual(reader.calls.metadata, ["child", ROOT_ID]);
  assert.equal(discoveries, 1);

  records.set("child", pageRecord("child", "Child updated", UPDATED_TIME));
  await coordinator.requestSync(ROOT_ID);
  assert.deepEqual(reader.calls.content, ["child"]);
  reader.calls.content.length = 0;
  records.set("added", pageRecord("added", "Added", UPDATED_TIME));
  nodes = [...nodes, { pageId: "added", parentPageId: ROOT_ID, title: "Added" }];
  now += SCHEDULER_INTERVALS.hierarchyMs;
  const refresh = await coordinator.requestSync(ROOT_ID);
  assert.equal(refresh.outcome, "success");
  assert.equal(refresh.mode, "refresh_hierarchy");
  assert.deepEqual(reader.calls.content, ["added"]);
  assert.equal(discoveries, 2);

  reader.calls.content.length = 0;
  nodes = nodes.filter((node) => node.pageId !== "child");
  now = Date.parse(FIXED_TIME) + SCHEDULER_INTERVALS.fullMs;
  assert.equal((await coordinator.requestSync(ROOT_ID)).outcome, "success");
  assert.equal(removals, 1);
  assert.deepEqual(reader.calls.content, []);
  assert.equal(discoveries, 3);
  await coordinator.requestSync(ROOT_ID);
  assert.equal(removals, 1);
  assert.deepEqual(modes, ["full", "incremental", "incremental", "refresh_hierarchy", "full", "incremental"]);
});
