/*
 * Purpose: Checks sync reconciliation engine.recovery behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const fixtureContext = require('../helpers/sync-reconciliation-engine-fixture.cjs');


fixtureContext.test("one page failure does not stop unrelated Incremental pages", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const nodes = fixtureContext.hierarchy(
    { pageId: fixtureContext.ROOT_ID, parentPageId: null, title: "Project" },
    { pageId: "a", parentPageId: fixtureContext.ROOT_ID, title: "A" },
    { pageId: "b", parentPageId: fixtureContext.ROOT_ID, title: "B" },
    { pageId: "d", parentPageId: fixtureContext.ROOT_ID, title: "D" },
  );
  const seeded = new Map(nodes.map((node) => [node.pageId, fixtureContext.pageRecord(node.pageId, node.title, "r1")]));
  await fixtureContext.seedProject(root, nodes, seeded);
  const current = new Map(nodes.map((node) => [
    node.pageId,
    fixtureContext.pageRecord(node.pageId, node.title, node.pageId === fixtureContext.ROOT_ID ? "r1" : "r2", [
      fixtureContext.paragraph(`new-${node.pageId}`, `updated ${node.pageId}`),
    ]),
  ]));
  const contentErrors = new Map([["b", Object.assign(new Error("Bad page."), { code: "malformed_response" })]]);
  const reader = fixtureContext.fakeReader(current, { contentErrors });

  const result = await fixtureContext.engineFor({ reader }).run(fixtureContext.request(root, fixtureContext.SYNC_MODES.INCREMENTAL));

  fixtureContext.assert.equal(result.outcome, "partial_success");
  fixtureContext.assert.equal(result.summary.committed, 2);
  fixtureContext.assert.equal(result.summary.failed, 1);
  fixtureContext.assert.deepEqual(reader.calls.content, ["a", "b", "d"]);
});


fixtureContext.test("a complete Full run with a page-processing failure confirms no removals", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const oldNodes = fixtureContext.hierarchy(
    { pageId: fixtureContext.ROOT_ID, parentPageId: null, title: "Project" },
    { pageId: "present", parentPageId: fixtureContext.ROOT_ID, title: "Present" },
    { pageId: "absent", parentPageId: fixtureContext.ROOT_ID, title: "Absent" },
  );
  const seeded = new Map(oldNodes.map((node) => [node.pageId, fixtureContext.pageRecord(node.pageId, node.title, "r1")]));
  await fixtureContext.seedProject(root, oldNodes, seeded);
  const currentNodes = oldNodes.filter((node) => node.pageId !== "absent");
  const current = new Map([
    [fixtureContext.ROOT_ID, seeded.get(fixtureContext.ROOT_ID)],
    ["present", fixtureContext.pageRecord("present", "Present", "r2")],
  ]);
  const result = await fixtureContext.engineFor({
    reader: fixtureContext.fakeReader(current, {
      contentErrors: new Map([["present", Object.assign(new Error("Failed."), { code: "temporary_failure" })]]),
    }),
    discovery: fixtureContext.fakeDiscovery(currentNodes),
  }).run(fixtureContext.request(root, fixtureContext.SYNC_MODES.FULL));

  fixtureContext.assert.equal(result.outcome, "partial_success");
  fixtureContext.assert.deepEqual(result.removalCandidates, []);
  fixtureContext.assert.equal(fixtureContext.projectState(await fixtureContext.manifest(root)).lastFullReconciliationAt, null);
});


fixtureContext.test("cancellation stops new page work and suppresses Full removal confirmation", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const oldNodes = fixtureContext.hierarchy(
    { pageId: fixtureContext.ROOT_ID, parentPageId: null, title: "Project" },
    { pageId: "child", parentPageId: fixtureContext.ROOT_ID, title: "Child" },
    { pageId: "absent", parentPageId: fixtureContext.ROOT_ID, title: "Absent" },
  );
  const records = new Map(oldNodes.map((node) => [node.pageId, fixtureContext.pageRecord(node.pageId, node.title, "r1")]));
  await fixtureContext.seedProject(root, oldNodes, records);
  const nodes = oldNodes.filter((node) => node.pageId !== "absent");
  const controller = new AbortController();
  const reader = fixtureContext.fakeReader(records, {
    async onMetadata(pageId) {
      if (pageId === "child") controller.abort();
    },
  });
  const result = await fixtureContext.engineFor({ reader, discovery: fixtureContext.fakeDiscovery(nodes) })
    .run(fixtureContext.request(root, fixtureContext.SYNC_MODES.FULL, controller.signal));

  fixtureContext.assert.equal(result.outcome, "canceled");
  fixtureContext.assert.deepEqual(result.removalCandidates, []);
  fixtureContext.assert.deepEqual(reader.calls.content, []);
});


fixtureContext.test("required asset failure preserves the prior page bundle", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const nodes = fixtureContext.hierarchy();
  const oldRecords = new Map([[fixtureContext.ROOT_ID, fixtureContext.pageRecord(fixtureContext.ROOT_ID, "Project", "r1", [fixtureContext.image("asset-block")])]]);
  await fixtureContext.seedProject(root, nodes, oldRecords);
  const beforeManifest = await fixtureContext.manifest(root);
  const beforePage = await fixtureContext.fs.readFile(fixtureContext.path.join(root, "index.md"), "utf8");
  const current = new Map([[fixtureContext.ROOT_ID, fixtureContext.pageRecord(fixtureContext.ROOT_ID, "Project", "r2", [
    fixtureContext.paragraph("changed", "Changed"),
    fixtureContext.image("asset-block-new"),
  ])]]);
  const result = await fixtureContext.engineFor({
    reader: fixtureContext.fakeReader(current),
    assets: fixtureContext.fakeAssets({ fail: new Set(["asset-block-new"]) }),
  }).run(fixtureContext.request(root, fixtureContext.SYNC_MODES.INCREMENTAL));

  fixtureContext.assert.equal(result.outcome, "failed");
  fixtureContext.assert.equal(await fixtureContext.fs.readFile(fixtureContext.path.join(root, "index.md"), "utf8"), beforePage);
  fixtureContext.assert.equal(fixtureContext.manifestPage(await fixtureContext.manifest(root), fixtureContext.ROOT_ID).generatedHash,
    fixtureContext.manifestPage(beforeManifest, fixtureContext.ROOT_ID).generatedHash);
  fixtureContext.assert.equal(fixtureContext.projectState(await fixtureContext.manifest(root)).content[0].revision, "r1");
});


fixtureContext.test("Safe Commit failure prevents content revision advancement", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const nodes = fixtureContext.hierarchy();
  const oldRecords = new Map([[fixtureContext.ROOT_ID, fixtureContext.pageRecord(fixtureContext.ROOT_ID, "Project", "r1")]]);
  const seeded = await fixtureContext.seedProject(root, nodes, oldRecords);
  const failingStorage = Object.create(seeded.storage);
  failingStorage.commitBundle = async () => {
    throw Object.assign(new Error("Commit failed."), { code: "ACTIVATION_FAILED" });
  };
  const current = new Map([[fixtureContext.ROOT_ID, fixtureContext.pageRecord(fixtureContext.ROOT_ID, "Project", "r2")]]);
  const result = await fixtureContext.engineFor({ reader: fixtureContext.fakeReader(current), storage: failingStorage })
    .run(fixtureContext.request(root, fixtureContext.SYNC_MODES.INCREMENTAL));

  fixtureContext.assert.equal(result.outcome, "failed");
  fixtureContext.assert.equal(fixtureContext.projectState(await fixtureContext.manifest(root)).content[0].revision, "r1");
});


for (const code of ["EACCES", "EROFS"]) fixtureContext.test(`REL-03 detected ${code} preserves the existing page and exposes safe recovery evidence`, async (t) => {
  const root = await fixtureContext.temporaryStorage(t), nodes = fixtureContext.hierarchy();
  const seeded = await fixtureContext.seedProject(root, nodes, new Map([[fixtureContext.ROOT_ID, fixtureContext.pageRecord(fixtureContext.ROOT_ID, "Project", "r1")]]));
  const before = await fixtureContext.fs.readFile(fixtureContext.path.join(root, "index.md"));
  const failingStorage = Object.create(seeded.storage);
  failingStorage.commitBundle = async () => { throw Object.assign(new Error("PRIVATE storage details"), { code }); };
  const result = await fixtureContext.engineFor({ reader: fixtureContext.fakeReader(new Map([[fixtureContext.ROOT_ID, fixtureContext.pageRecord(fixtureContext.ROOT_ID, "Project", "r2")]])), storage: failingStorage })
    .run(fixtureContext.request(root, fixtureContext.SYNC_MODES.INCREMENTAL));
  const issues = require("../../packages/shared-contracts/src/sync-issues.cjs").issuesFromResult(result);
  fixtureContext.assert.equal(result.summary.failed, 1);
  fixtureContext.assert.equal(issues[0].code, code === "EACCES" ? "STORAGE_PERMISSION_DENIED" : "STORAGE_WRITE_FAILED");
  fixtureContext.assert.deepEqual(await fixtureContext.fs.readFile(fixtureContext.path.join(root, "index.md")), before);
  fixtureContext.assert.equal(fixtureContext.projectState(await fixtureContext.manifest(root)).content[0].revision, "r1");
  fixtureContext.assert.doesNotMatch(JSON.stringify(issues), /PRIVATE|systemError|stack/);
});


fixtureContext.test("cancellation during Safe Commit lets the commit reach safety and returns canceled", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const nodes = fixtureContext.hierarchy();
  const oldRecords = new Map([[fixtureContext.ROOT_ID, fixtureContext.pageRecord(fixtureContext.ROOT_ID, "Project", "r1")]]);
  const seeded = await fixtureContext.seedProject(root, nodes, oldRecords);
  const controller = new AbortController();
  const storage = Object.create(seeded.storage);
  storage.commitBundle = async (input) => {
    controller.abort();
    return seeded.storage.commitBundle(input);
  };
  const current = new Map([[fixtureContext.ROOT_ID, fixtureContext.pageRecord(
    fixtureContext.ROOT_ID,
    "Project",
    "r2",
    [fixtureContext.paragraph("changed", "Committed before stop")],
  )]]);

  const result = await fixtureContext.engineFor({ reader: fixtureContext.fakeReader(current), storage })
    .run(fixtureContext.request(root, fixtureContext.SYNC_MODES.INCREMENTAL, controller.signal));

  fixtureContext.assert.equal(result.outcome, "canceled");
  fixtureContext.assert.equal(result.summary.committed, 1);
  fixtureContext.assert.match(await fixtureContext.fs.readFile(fixtureContext.path.join(root, "index.md"), "utf8"), /Committed before stop/);
  fixtureContext.assert.equal(fixtureContext.projectState(await fixtureContext.manifest(root)).content[0].revision, "r2");
});


fixtureContext.test("interruption before native relocation preserves the prior committed path", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const nodes = fixtureContext.hierarchy(
    { pageId: fixtureContext.ROOT_ID, parentPageId: null, title: "Project" },
    { pageId: "page-1", parentPageId: fixtureContext.ROOT_ID, title: "Old" },
  );
  const records = new Map(nodes.map((node) => [node.pageId, fixtureContext.pageRecord(node.pageId, node.title, "r1")]));
  const seeded = await fixtureContext.seedProject(root, nodes, records);
  const resolvedRoot = await fixtureContext.fs.realpath(root);
  const newTarget = fixtureContext.path.join(resolvedRoot, "New", "index.md");
  let failed = false;
  const storage = fixtureContext.createStorage({ committer: fixtureContext.createCommitter({
    safeCommitCheckpoint: async (name, context) => {
      if (!failed && name === "before_managed_mutation" && context.operation === "relocation") {
        failed = true;
        throw Object.assign(new Error("Synthetic relocation failure."), { code: "EIO" });
      }
    },
  }) });
  const renamed = nodes.map((node) => node.pageId === "page-1" ? { ...node, title: "New" } : node);
  const result = await fixtureContext.engineFor({
    reader: fixtureContext.fakeReader(records),
    discovery: fixtureContext.fakeDiscovery(renamed),
    storage,
  }).run(fixtureContext.request(root, fixtureContext.SYNC_MODES.REFRESH_HIERARCHY));

  fixtureContext.assert.equal(failed, true);
  fixtureContext.assert.equal(result.outcome, "partial_success");
  fixtureContext.assert.equal(fixtureContext.manifestPage(await fixtureContext.manifest(root), "page-1").targetRelativePath,
    seeded.plan.pageTargets["page-1"]);
  await fixtureContext.fs.access(fixtureContext.path.join(root, seeded.plan.pageTargets["page-1"]));
  await fixtureContext.assert.rejects(fixtureContext.fs.access(newTarget));
});


fixtureContext.test("a total operational page failure produces failed", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const records = new Map([[fixtureContext.ROOT_ID, fixtureContext.pageRecord(fixtureContext.ROOT_ID, "Project", "r1")]]);
  await fixtureContext.seedProject(root, fixtureContext.hierarchy(), records);
  const errors = new Map([[fixtureContext.ROOT_ID, Object.assign(new Error("Offline."), { code: "temporary_failure" })]]);
  const result = await fixtureContext.engineFor({ reader: fixtureContext.fakeReader(records, { metadataErrors: errors }) })
    .run(fixtureContext.request(root, fixtureContext.SYNC_MODES.INCREMENTAL));
  fixtureContext.assert.equal(result.outcome, "failed");
});
