/*
 * Purpose: Checks sync reconciliation engine.core behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const fixtureContext = require('../helpers/sync-reconciliation-engine-fixture.cjs');


fixtureContext.test("Incremental checks each known page independently of its parent", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const nodes = fixtureContext.hierarchy(
    { pageId: fixtureContext.ROOT_ID, parentPageId: null, title: "Project" },
    { pageId: "child", parentPageId: fixtureContext.ROOT_ID, title: "Child" },
  );
  const seeded = new Map([
    [fixtureContext.ROOT_ID, fixtureContext.pageRecord(fixtureContext.ROOT_ID, "Project", "root-r1")],
    ["child", fixtureContext.pageRecord("child", "Child", "child-r1")],
  ]);
  await fixtureContext.seedProject(root, nodes, seeded);
  const current = new Map([
    [fixtureContext.ROOT_ID, seeded.get(fixtureContext.ROOT_ID)],
    ["child", fixtureContext.pageRecord("child", "Child", "child-r2", [fixtureContext.paragraph("new", "New")])],
  ]);
  const reader = fixtureContext.fakeReader(current);

  const result = await fixtureContext.engineFor({ reader }).run(fixtureContext.request(root, fixtureContext.SYNC_MODES.INCREMENTAL));

  fixtureContext.assert.deepEqual(reader.calls.metadata, ["child", fixtureContext.ROOT_ID]);
  fixtureContext.assert.deepEqual(reader.calls.content, ["child"]);
  fixtureContext.assert.equal(result.summary.unchanged, 1);
  fixtureContext.assert.equal(result.summary.committed, 1);
});


fixtureContext.test("Incremental preserves an inaccessible page and continues", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const nodes = fixtureContext.hierarchy(
    { pageId: fixtureContext.ROOT_ID, parentPageId: null, title: "Project" },
    { pageId: "child", parentPageId: fixtureContext.ROOT_ID, title: "Child" },
  );
  const records = new Map([
    [fixtureContext.ROOT_ID, fixtureContext.pageRecord(fixtureContext.ROOT_ID, "Project", "r1")],
    ["child", fixtureContext.pageRecord("child", "Child", "r1")],
  ]);
  const seeded = await fixtureContext.seedProject(root, nodes, records);
  const childPath = seeded.plan.pageTargets.child;
  const before = await fixtureContext.fs.readFile(fixtureContext.path.join(root, childPath), "utf8");
  const errors = new Map([["child", Object.assign(new Error("Denied."), { code: "inaccessible" })]]);

  const result = await fixtureContext.engineFor({ reader: fixtureContext.fakeReader(records, { metadataErrors: errors }) })
    .run(fixtureContext.request(root, fixtureContext.SYNC_MODES.INCREMENTAL));

  fixtureContext.assert.equal(result.outcome, "partial_success");
  fixtureContext.assert.equal(result.summary.inaccessible, 1);
  fixtureContext.assert.equal(await fixtureContext.fs.readFile(fixtureContext.path.join(root, childPath), "utf8"), before);
  fixtureContext.assert.deepEqual(result.removalCandidates, []);
});


fixtureContext.test("successful Incremental advances only lastSuccessfulSyncAt", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const nodes = fixtureContext.hierarchy();
  const records = new Map([[fixtureContext.ROOT_ID, fixtureContext.pageRecord(fixtureContext.ROOT_ID, "Project", "r1")]]);
  await fixtureContext.seedProject(root, nodes, records, { lastFullReconciliationAt: fixtureContext.FIXED_TIME });

  const result = await fixtureContext.engineFor({ reader: fixtureContext.fakeReader(records), clock: () => fixtureContext.UPDATED_TIME })
    .run(fixtureContext.request(root, fixtureContext.SYNC_MODES.INCREMENTAL));
  const state = fixtureContext.projectState(await fixtureContext.manifest(root));

  fixtureContext.assert.equal(result.outcome, "success");
  fixtureContext.assert.equal(state.lastSuccessfulSyncAt, fixtureContext.UPDATED_TIME);
  fixtureContext.assert.deepEqual(state.lastHierarchyDiscovery, { completedAt: fixtureContext.FIXED_TIME, complete: true });
  fixtureContext.assert.equal(state.lastFullReconciliationAt, fixtureContext.FIXED_TIME);
});


fixtureContext.test("local conflict is reported without overwrite and unrelated pages continue", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const nodes = fixtureContext.hierarchy(
    { pageId: fixtureContext.ROOT_ID, parentPageId: null, title: "Project" },
    { pageId: "child", parentPageId: fixtureContext.ROOT_ID, title: "Child" },
  );
  const seededRecords = new Map(nodes.map((node) => [node.pageId, fixtureContext.pageRecord(node.pageId, node.title, "r1")]));
  const seeded = await fixtureContext.seedProject(root, nodes, seededRecords);
  await fixtureContext.fs.writeFile(fixtureContext.path.join(root, seeded.plan.pageTargets.child), "# Local edit\n");
  const current = new Map(nodes.map((node) => [node.pageId, fixtureContext.pageRecord(
    node.pageId,
    node.title,
    "r2",
    [fixtureContext.paragraph(`changed-${node.pageId}`, `Changed ${node.pageId}`)],
  )]));
  const result = await fixtureContext.engineFor({ reader: fixtureContext.fakeReader(current) })
    .run(fixtureContext.request(root, fixtureContext.SYNC_MODES.INCREMENTAL));

  fixtureContext.assert.equal(result.outcome, "partial_success");
  fixtureContext.assert.equal(result.summary.conflicted, 1);
  fixtureContext.assert.equal(result.summary.committed, 1);
  fixtureContext.assert.equal(await fixtureContext.fs.readFile(fixtureContext.path.join(root, seeded.plan.pageTargets.child), "utf8"), "# Local edit\n");
});


fixtureContext.test("mixed successful and failed page work produces partial_success with safe counts", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const nodes = fixtureContext.hierarchy(
    { pageId: fixtureContext.ROOT_ID, parentPageId: null, title: "Private Project Title" },
    { pageId: "child", parentPageId: fixtureContext.ROOT_ID, title: "Private Child Title" },
  );
  const seeded = new Map(nodes.map((node) => [node.pageId, fixtureContext.pageRecord(node.pageId, node.title, "r1")]));
  await fixtureContext.seedProject(root, nodes, seeded);
  const current = new Map([
    [fixtureContext.ROOT_ID, fixtureContext.pageRecord(fixtureContext.ROOT_ID, "Private Project Title", "r1")],
    ["child", fixtureContext.pageRecord("child", "Private Child Title", "r2")],
  ]);
  const result = await fixtureContext.engineFor({
    reader: fixtureContext.fakeReader(current, {
      contentErrors: new Map([["child", Object.assign(new Error("Private body"), { code: "malformed_response" })]]),
    }),
  }).run(fixtureContext.request(root, fixtureContext.SYNC_MODES.INCREMENTAL));

  fixtureContext.assert.equal(result.outcome, "partial_success");
  fixtureContext.assert.deepEqual(result.summary, {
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
  fixtureContext.assert.doesNotMatch(serialized, /Private Project Title|Private Child Title|Private body/);
});


fixtureContext.test("repeated identical runs are deterministic apart from no private data", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const records = new Map([[fixtureContext.ROOT_ID, fixtureContext.pageRecord(fixtureContext.ROOT_ID, "Project", "r1")]]);
  await fixtureContext.seedProject(root, fixtureContext.hierarchy(), records);
  const engine = fixtureContext.engineFor({ reader: fixtureContext.fakeReader(records) });
  const first = await engine.run(fixtureContext.request(root, fixtureContext.SYNC_MODES.INCREMENTAL));
  const second = await engine.run(fixtureContext.request(root, fixtureContext.SYNC_MODES.INCREMENTAL));
  fixtureContext.assert.deepEqual(first, second);
});


fixtureContext.test("sync-core performs no direct filesystem writes or Notion mutations", async () => {
  const source = await fixtureContext.fs.readFile(
    fixtureContext.path.join(__dirname, "../../packages/sync-core/src/sync-engine.cjs"),
    "utf8",
  );
  fixtureContext.assert.doesNotMatch(source, /node:fs|writeFile|rename\(|rm\(/);
  fixtureContext.assert.doesNotMatch(source, /pages\.(create|update)|blocks\.(delete|update)|archived\s*:/);
});
