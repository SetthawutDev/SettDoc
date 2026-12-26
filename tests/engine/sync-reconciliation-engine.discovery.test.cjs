/*
 * Purpose: Checks sync reconciliation engine.discovery behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const fixtureContext = require('../helpers/sync-reconciliation-engine-fixture.cjs');


fixtureContext.test("successful Refresh Hierarchy advances hierarchy time but not ordinary sync time", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const nodes = fixtureContext.hierarchy();
  const records = new Map([[fixtureContext.ROOT_ID, fixtureContext.pageRecord(fixtureContext.ROOT_ID, "Project", "r1")]]);
  await fixtureContext.seedProject(root, nodes, records, { lastFullReconciliationAt: fixtureContext.FIXED_TIME });

  const result = await fixtureContext.engineFor({
    reader: fixtureContext.fakeReader(records),
    discovery: fixtureContext.fakeDiscovery(nodes),
    clock: () => fixtureContext.UPDATED_TIME,
  }).run(fixtureContext.request(root, fixtureContext.SYNC_MODES.REFRESH_HIERARCHY));
  const state = fixtureContext.projectState(await fixtureContext.manifest(root));

  fixtureContext.assert.equal(result.outcome, "success");
  fixtureContext.assert.equal(state.lastSuccessfulSyncAt, fixtureContext.FIXED_TIME);
  fixtureContext.assert.deepEqual(state.lastHierarchyDiscovery, { completedAt: fixtureContext.UPDATED_TIME, complete: true });
  fixtureContext.assert.equal(state.lastFullReconciliationAt, fixtureContext.FIXED_TIME);
});


fixtureContext.test("successful Full advances sync, hierarchy, and Full timestamps", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const nodes = fixtureContext.hierarchy();
  const records = new Map([[fixtureContext.ROOT_ID, fixtureContext.pageRecord(fixtureContext.ROOT_ID, "Project", "r1")]]);
  await fixtureContext.seedProject(root, nodes, records, { lastFullReconciliationAt: fixtureContext.FIXED_TIME });

  const result = await fixtureContext.engineFor({
    reader: fixtureContext.fakeReader(records),
    discovery: fixtureContext.fakeDiscovery(nodes),
    clock: () => fixtureContext.UPDATED_TIME,
  }).run(fixtureContext.request(root, fixtureContext.SYNC_MODES.FULL));
  const state = fixtureContext.projectState(await fixtureContext.manifest(root));

  fixtureContext.assert.equal(result.outcome, "success");
  fixtureContext.assert.equal(state.lastSuccessfulSyncAt, fixtureContext.UPDATED_TIME);
  fixtureContext.assert.deepEqual(state.lastHierarchyDiscovery, { completedAt: fixtureContext.UPDATED_TIME, complete: true });
  fixtureContext.assert.equal(state.lastFullReconciliationAt, fixtureContext.UPDATED_TIME);
});


fixtureContext.test("Refresh Hierarchy discovers and commits a new page", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const oldNodes = fixtureContext.hierarchy();
  const records = new Map([
    [fixtureContext.ROOT_ID, fixtureContext.pageRecord(fixtureContext.ROOT_ID, "Project", "r1")],
    ["new", fixtureContext.pageRecord("new", "New", "n1")],
  ]);
  await fixtureContext.seedProject(root, oldNodes, new Map([[fixtureContext.ROOT_ID, records.get(fixtureContext.ROOT_ID)]]));
  const nodes = fixtureContext.hierarchy(
    oldNodes[0],
    { pageId: "new", parentPageId: fixtureContext.ROOT_ID, title: "New" },
  );
  const result = await fixtureContext.engineFor({ reader: fixtureContext.fakeReader(records), discovery: fixtureContext.fakeDiscovery(nodes) })
    .run(fixtureContext.request(root, fixtureContext.SYNC_MODES.REFRESH_HIERARCHY));

  fixtureContext.assert.equal(result.outcome, "success");
  fixtureContext.assert.equal(result.pages.find((item) => item.pageId === "new").classification, "new");
  fixtureContext.assert.ok(fixtureContext.manifestPage(await fixtureContext.manifest(root), "new"));
});


fixtureContext.test("Refresh Hierarchy recognizes a title change by stable ID and safely relocates", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const oldNodes = fixtureContext.hierarchy(
    { pageId: fixtureContext.ROOT_ID, parentPageId: null, title: "Project" },
    { pageId: "page-1", parentPageId: fixtureContext.ROOT_ID, title: "Old" },
  );
  const records = new Map([
    [fixtureContext.ROOT_ID, fixtureContext.pageRecord(fixtureContext.ROOT_ID, "Project", "r1")],
    ["page-1", fixtureContext.pageRecord("page-1", "New", "r1")],
  ]);
  const seeded = await fixtureContext.seedProject(root, oldNodes, records);
  const oldPath = seeded.plan.pageTargets["page-1"];
  const newNodes = fixtureContext.hierarchy(oldNodes[0], { ...oldNodes[1], title: "New" });
  const reader = fixtureContext.fakeReader(records);

  const result = await fixtureContext.engineFor({ reader, discovery: fixtureContext.fakeDiscovery(newNodes) })
    .run(fixtureContext.request(root, fixtureContext.SYNC_MODES.REFRESH_HIERARCHY));

  const entry = fixtureContext.manifestPage(await fixtureContext.manifest(root), "page-1");
  fixtureContext.assert.equal(result.pages.find((item) => item.pageId === "page-1").status, "relocated");
  fixtureContext.assert.equal(entry.targetRelativePath, "New/index.md");
  await fixtureContext.assert.rejects(fixtureContext.fs.access(fixtureContext.path.join(root, oldPath)));
  fixtureContext.assert.deepEqual(reader.calls.content, []);
});


fixtureContext.test("Refresh Hierarchy parent movement changes descendant paths", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const oldNodes = fixtureContext.hierarchy(
    { pageId: fixtureContext.ROOT_ID, parentPageId: null, title: "Project" },
    { pageId: "left", parentPageId: fixtureContext.ROOT_ID, title: "Left" },
    { pageId: "right", parentPageId: fixtureContext.ROOT_ID, title: "Right" },
    { pageId: "child", parentPageId: "left", title: "Child" },
    { pageId: "grand", parentPageId: "child", title: "Grand" },
  );
  const records = new Map(oldNodes.map((node) => [node.pageId, fixtureContext.pageRecord(node.pageId, node.title, "r1")]));
  await fixtureContext.seedProject(root, oldNodes, records);
  const newNodes = oldNodes.map((node) => node.pageId === "child"
    ? { ...node, parentPageId: "right" }
    : node);
  const result = await fixtureContext.engineFor({ reader: fixtureContext.fakeReader(records), discovery: fixtureContext.fakeDiscovery(newNodes) })
    .run(fixtureContext.request(root, fixtureContext.SYNC_MODES.REFRESH_HIERARCHY));
  const value = await fixtureContext.manifest(root);

  fixtureContext.assert.equal(fixtureContext.manifestPage(value, "child").targetRelativePath, "Right/Child/index.md");
  fixtureContext.assert.equal(fixtureContext.manifestPage(value, "grand").targetRelativePath, "Right/Child/Grand/index.md");
  fixtureContext.assert.equal(result.summary.relocated, 2);
});


fixtureContext.test("Refresh Hierarchy does not retrieve unchanged content unnecessarily", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const nodes = fixtureContext.hierarchy();
  const records = new Map([[fixtureContext.ROOT_ID, fixtureContext.pageRecord(fixtureContext.ROOT_ID, "Project", "r1")]]);
  await fixtureContext.seedProject(root, nodes, records);
  const reader = fixtureContext.fakeReader(records);
  await fixtureContext.engineFor({ reader, discovery: fixtureContext.fakeDiscovery(nodes) })
    .run(fixtureContext.request(root, fixtureContext.SYNC_MODES.REFRESH_HIERARCHY));
  fixtureContext.assert.deepEqual(reader.calls.content, []);
});


fixtureContext.test("incomplete hierarchy discovery preserves prior authoritative hierarchy", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const nodes = fixtureContext.hierarchy(
    { pageId: fixtureContext.ROOT_ID, parentPageId: null, title: "Project" },
    { pageId: "known", parentPageId: fixtureContext.ROOT_ID, title: "Known" },
  );
  const records = new Map(nodes.map((node) => [node.pageId, fixtureContext.pageRecord(node.pageId, node.title, "r1")]));
  await fixtureContext.seedProject(root, nodes, records);
  const incomplete = fixtureContext.fakeDiscovery([nodes[0]], {
    complete: false,
    failures: [{ code: "inaccessible", pageId: "known", parentPageId: fixtureContext.ROOT_ID, stage: "page_metadata" }],
  });

  const result = await fixtureContext.engineFor({ reader: fixtureContext.fakeReader(records), discovery: incomplete })
    .run(fixtureContext.request(root, fixtureContext.SYNC_MODES.REFRESH_HIERARCHY));
  const state = fixtureContext.projectState(await fixtureContext.manifest(root));

  fixtureContext.assert.equal(result.outcome, "partial_success");
  fixtureContext.assert.deepEqual(state.authoritativeHierarchy, [...nodes].sort((a, b) => a.pageId.localeCompare(b.pageId)));
  fixtureContext.assert.deepEqual(state.lastHierarchyDiscovery, { completedAt: fixtureContext.FIXED_TIME, complete: true });
  fixtureContext.assert.deepEqual(result.removalCandidates, []);
});


fixtureContext.test("incomplete discovery can process safe positive additions without making them authoritative", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const prior = fixtureContext.hierarchy();
  const records = new Map([
    [fixtureContext.ROOT_ID, fixtureContext.pageRecord(fixtureContext.ROOT_ID, "Project", "r1")],
    ["positive", fixtureContext.pageRecord("positive", "Positive", "p1")],
  ]);
  await fixtureContext.seedProject(root, prior, new Map([[fixtureContext.ROOT_ID, records.get(fixtureContext.ROOT_ID)]]));
  const positive = { pageId: "positive", parentPageId: fixtureContext.ROOT_ID, title: "Positive" };
  const discovery = fixtureContext.fakeDiscovery([prior[0], positive], {
    complete: false,
    failures: [{ code: "temporary_failure", pageId: "unknown", parentPageId: fixtureContext.ROOT_ID, stage: "block_traversal" }],
  });

  const result = await fixtureContext.engineFor({ reader: fixtureContext.fakeReader(records), discovery })
    .run(fixtureContext.request(root, fixtureContext.SYNC_MODES.REFRESH_HIERARCHY));
  const value = await fixtureContext.manifest(root);

  fixtureContext.assert.ok(fixtureContext.manifestPage(value, "positive"));
  fixtureContext.assert.deepEqual(fixtureContext.projectState(value).authoritativeHierarchy, prior);
  fixtureContext.assert.deepEqual(result.removalCandidates, []);
});


fixtureContext.test("complete Refresh Hierarchy records structural absence but emits no confirmed removal", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const oldNodes = fixtureContext.hierarchy(
    { pageId: fixtureContext.ROOT_ID, parentPageId: null, title: "Project" },
    { pageId: "absent", parentPageId: fixtureContext.ROOT_ID, title: "Absent" },
  );
  const records = new Map(oldNodes.map((node) => [node.pageId, fixtureContext.pageRecord(node.pageId, node.title, "r1")]));
  const seeded = await fixtureContext.seedProject(root, oldNodes, records);
  const result = await fixtureContext.engineFor({
    reader: fixtureContext.fakeReader(new Map([[fixtureContext.ROOT_ID, records.get(fixtureContext.ROOT_ID)]])),
    discovery: fixtureContext.fakeDiscovery([oldNodes[0]]),
  }).run(fixtureContext.request(root, fixtureContext.SYNC_MODES.REFRESH_HIERARCHY));
  const value = await fixtureContext.manifest(root);

  fixtureContext.assert.equal(result.outcome, "success");
  fixtureContext.assert.deepEqual(result.removalCandidates, []);
  fixtureContext.assert.deepEqual(fixtureContext.projectState(value).authoritativeHierarchy, [oldNodes[0]]);
  await fixtureContext.fs.access(fixtureContext.path.join(root, seeded.plan.pageTargets.absent));
});


fixtureContext.test("successful complete Full reconciles every discovered page", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const nodes = fixtureContext.hierarchy(
    { pageId: fixtureContext.ROOT_ID, parentPageId: null, title: "Project" },
    { pageId: "child", parentPageId: fixtureContext.ROOT_ID, title: "Child" },
  );
  const records = new Map(nodes.map((node) => [node.pageId, fixtureContext.pageRecord(node.pageId, node.title, "r1")]));
  const result = await fixtureContext.engineFor({ reader: fixtureContext.fakeReader(records), discovery: fixtureContext.fakeDiscovery(nodes) })
    .run(fixtureContext.request(root, fixtureContext.SYNC_MODES.FULL));

  fixtureContext.assert.equal(result.outcome, "success");
  fixtureContext.assert.equal(result.summary.examined, 2);
  fixtureContext.assert.equal(result.summary.committed, 2);
  fixtureContext.assert.equal(fixtureContext.projectState(await fixtureContext.manifest(root)).lastFullReconciliationAt, fixtureContext.FIXED_TIME);
});


fixtureContext.test("page references use the final hierarchy plan before candidate hashing", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const nodes = fixtureContext.hierarchy(
    { pageId: fixtureContext.ROOT_ID, parentPageId: null, title: "Project" },
    { pageId: "child", parentPageId: fixtureContext.ROOT_ID, title: "Child" },
  );
  const records = new Map([
    [fixtureContext.ROOT_ID, fixtureContext.pageRecord(fixtureContext.ROOT_ID, "Project", "r1", [fixtureContext.pageReference("ref", "child", "Child")])],
    ["child", fixtureContext.pageRecord("child", "Child", "r1")],
  ]);
  const result = await fixtureContext.engineFor({ reader: fixtureContext.fakeReader(records), discovery: fixtureContext.fakeDiscovery(nodes) })
    .run(fixtureContext.request(root, fixtureContext.SYNC_MODES.FULL));
  const entry = fixtureContext.manifestPage(await fixtureContext.manifest(root), fixtureContext.ROOT_ID);
  const markdown = await fixtureContext.fs.readFile(fixtureContext.path.join(root, entry.targetRelativePath), "utf8");

  fixtureContext.assert.equal(result.outcome, "success");
  fixtureContext.assert.match(markdown, /\[Child\]\(Child\/index\.md\)/);
  fixtureContext.assert.equal(fixtureContext.createHash("sha256").update(markdown).digest("hex"), entry.generatedHash);
  fixtureContext.assert.equal(entry.sourceMap.markdownHash, entry.generatedHash);
});


fixtureContext.test("routine coordinator reuses the engine for first, incremental, hierarchy and full runs", async (t) => {
  const { createDesktopSyncCoordinator } = require("../../apps/desktop/main/src/sync-coordinator.cjs");
  const { memoryLatestRuns } = require("../helpers/memory-latest-runs.cjs");
  const { SCHEDULER_INTERVALS } = require("../../packages/sync-core/src/sync-scheduler.cjs");
  const root = await fixtureContext.temporaryStorage(t);
  const storage = fixtureContext.createStorage();
  let now = Date.parse(fixtureContext.FIXED_TIME);
  let nodes = fixtureContext.hierarchy(
    { pageId: fixtureContext.ROOT_ID, parentPageId: null, title: "Project" },
    { pageId: "child", parentPageId: fixtureContext.ROOT_ID, title: "Child" },
  );
  const records = new Map([
    [fixtureContext.ROOT_ID, fixtureContext.pageRecord(fixtureContext.ROOT_ID, "Project", fixtureContext.FIXED_TIME)],
    ["child", fixtureContext.pageRecord("child", "Child", fixtureContext.FIXED_TIME)],
  ]);
  const reader = fixtureContext.fakeReader(records);
  let discoveries = 0;
  let removals = 0;
  const modes = [];
  const engine = fixtureContext.engineFor({ reader, storage, clock: () => new Date(now).toISOString(), discovery: {
    async discover() { discoveries += 1; return { rootPageId: fixtureContext.ROOT_ID, nodes, complete: true, failures: [] }; },
  } });
  const settings = { connection: { status: "connected" }, mainFolder: fixtureContext.path.dirname(root), globallyPaused: false,
    projects: [{ rootPageId: fixtureContext.ROOT_ID, relativeMirrorFolder: fixtureContext.path.basename(root), paused: false }] };
  const coordinator = createDesktopSyncCoordinator({
    stateDirectory: root,
    latestRunRepository: memoryLatestRuns(),
    repository: { load: async () => settings, getProject: async () => settings.projects[0] },
    schedulerOptions: { clock: () => now },
    runtime: {
      async getCommittedState() { return (await storage.load({ storageRoot: root, projectId: fixtureContext.ROOT_ID, rootPageId: fixtureContext.ROOT_ID })).project; },
      runProject(input) {
        modes.push(input.mode);
        return engine.run({ ...input, projectId: fixtureContext.ROOT_ID, rootPageId: fixtureContext.ROOT_ID, storageRoot: root });
      },
      applyRemovalCandidate(_key, candidate) { removals += 1; return storage.applyRemovalCandidate({ storageRoot: root, candidate }); },
    },
  });
  fixtureContext.assert.equal((await coordinator.requestSync(fixtureContext.ROOT_ID)).outcome, "success");
  fixtureContext.assert.deepEqual(reader.calls.content, ["child", fixtureContext.ROOT_ID]);
  fixtureContext.assert.equal(discoveries, 1);
  reader.calls.content.length = 0;
  reader.calls.metadata.length = 0;
  fixtureContext.assert.equal((await coordinator.requestSync(fixtureContext.ROOT_ID)).outcome, "success");
  fixtureContext.assert.deepEqual(reader.calls.content, []);
  fixtureContext.assert.deepEqual(reader.calls.metadata, ["child", fixtureContext.ROOT_ID]);
  fixtureContext.assert.equal(discoveries, 1);

  records.set("child", fixtureContext.pageRecord("child", "Child updated", fixtureContext.UPDATED_TIME));
  await coordinator.requestSync(fixtureContext.ROOT_ID);
  fixtureContext.assert.deepEqual(reader.calls.content, ["child"]);
  reader.calls.content.length = 0;
  records.set("added", fixtureContext.pageRecord("added", "Added", fixtureContext.UPDATED_TIME));
  nodes = [...nodes, { pageId: "added", parentPageId: fixtureContext.ROOT_ID, title: "Added" }];
  now += SCHEDULER_INTERVALS.hierarchyMs;
  const refresh = await coordinator.requestSync(fixtureContext.ROOT_ID);
  fixtureContext.assert.equal(refresh.outcome, "success");
  fixtureContext.assert.equal(refresh.mode, "refresh_hierarchy");
  fixtureContext.assert.deepEqual(reader.calls.content, ["added"]);
  fixtureContext.assert.equal(discoveries, 2);

  reader.calls.content.length = 0;
  nodes = nodes.filter((node) => node.pageId !== "child");
  now = Date.parse(fixtureContext.FIXED_TIME) + SCHEDULER_INTERVALS.fullMs;
  fixtureContext.assert.equal((await coordinator.requestSync(fixtureContext.ROOT_ID)).outcome, "success");
  fixtureContext.assert.equal(removals, 1);
  fixtureContext.assert.deepEqual(reader.calls.content, []);
  fixtureContext.assert.equal(discoveries, 3);
  await coordinator.requestSync(fixtureContext.ROOT_ID);
  fixtureContext.assert.equal(removals, 1);
  fixtureContext.assert.deepEqual(modes, ["full", "incremental", "incremental", "refresh_hierarchy", "full", "incremental"]);
});
