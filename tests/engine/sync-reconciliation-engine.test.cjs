/*
 * Purpose: Checks sync reconciliation engine behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const fixtureContext = require('../helpers/sync-reconciliation-engine-fixture.cjs');


fixtureContext.test("Incremental skips complete content retrieval for a valid unchanged page", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const nodes = fixtureContext.hierarchy();
  const records = new Map([[fixtureContext.ROOT_ID, fixtureContext.pageRecord(fixtureContext.ROOT_ID, "Project", "r1")]]);
  await fixtureContext.seedProject(root, nodes, records);
  const reader = fixtureContext.fakeReader(records);

  const result = await fixtureContext.engineFor({ reader }).run(fixtureContext.request(root, fixtureContext.SYNC_MODES.INCREMENTAL));

  fixtureContext.assert.equal(result.outcome, "success");
  fixtureContext.assert.deepEqual(reader.calls.metadata, [fixtureContext.ROOT_ID]);
  fixtureContext.assert.deepEqual(reader.calls.content, []);
  fixtureContext.assert.equal(result.summary.unchanged, 1);
});


fixtureContext.test("Incremental retrieves, converts, and safely commits a changed page", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const nodes = fixtureContext.hierarchy();
  const oldRecords = new Map([[fixtureContext.ROOT_ID, fixtureContext.pageRecord(fixtureContext.ROOT_ID, "Project", "r1")]]);
  await fixtureContext.seedProject(root, nodes, oldRecords);
  const records = new Map([[fixtureContext.ROOT_ID, fixtureContext.pageRecord(
    fixtureContext.ROOT_ID,
    "Project",
    "r2",
    [fixtureContext.paragraph("changed", "Changed body")],
  )]]);
  const reader = fixtureContext.fakeReader(records);

  const result = await fixtureContext.engineFor({ reader }).run(fixtureContext.request(root, fixtureContext.SYNC_MODES.INCREMENTAL));

  fixtureContext.assert.equal(result.outcome, "success");
  fixtureContext.assert.deepEqual(reader.calls.content, [fixtureContext.ROOT_ID]);
  fixtureContext.assert.match(await fixtureContext.fs.readFile(fixtureContext.path.join(root, "index.md"), "utf8"), /Changed body/);
  fixtureContext.assert.equal(fixtureContext.projectState(await fixtureContext.manifest(root)).content[0].revision, "r2");
});


fixtureContext.test("Incremental never produces removal candidates", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const records = new Map([[fixtureContext.ROOT_ID, fixtureContext.pageRecord(fixtureContext.ROOT_ID, "Project", "r1")]]);
  await fixtureContext.seedProject(root, fixtureContext.hierarchy(), records);
  const result = await fixtureContext.engineFor({ reader: fixtureContext.fakeReader(records) })
    .run(fixtureContext.request(root, fixtureContext.SYNC_MODES.INCREMENTAL));
  fixtureContext.assert.deepEqual(result.removalCandidates, []);
  fixtureContext.assert.equal(result.summary.removalCandidates, 0);
});


fixtureContext.test("successful complete Full confirms an absent committed page without deleting it", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const oldNodes = fixtureContext.hierarchy(
    { pageId: fixtureContext.ROOT_ID, parentPageId: null, title: "Project" },
    { pageId: "absent", parentPageId: fixtureContext.ROOT_ID, title: "Absent" },
  );
  const records = new Map(oldNodes.map((node) => [node.pageId, fixtureContext.pageRecord(node.pageId, node.title, "r1")]));
  const seeded = await fixtureContext.seedProject(root, oldNodes, records);
  const absentPath = seeded.plan.pageTargets.absent;
  const result = await fixtureContext.engineFor({
    reader: fixtureContext.fakeReader(new Map([[fixtureContext.ROOT_ID, records.get(fixtureContext.ROOT_ID)]])),
    discovery: fixtureContext.fakeDiscovery([oldNodes[0]]),
  }).run(fixtureContext.request(root, fixtureContext.SYNC_MODES.FULL));

  fixtureContext.assert.equal(result.outcome, "success");
  fixtureContext.assert.equal(result.removalCandidates.length, 1);
  fixtureContext.assert.equal(result.removalCandidates[0].pageId, "absent");
  fixtureContext.assert.equal(result.removalCandidates[0].priorManagedPath, absentPath);
  await fixtureContext.fs.access(fixtureContext.path.join(root, absentPath));
  fixtureContext.assert.ok(fixtureContext.manifestPage(await fixtureContext.manifest(root), "absent"));
});


for (const [name, failure] of [
  ["failed branch", { code: "temporary_failure", stage: "block_traversal" }],
  ["pagination failure", { code: "malformed_response", stage: "block_traversal" }],
  ["inaccessible hierarchy branch", { code: "inaccessible", stage: "page_metadata" }],
]) {
  fixtureContext.test(`${name} suppresses all Full removal confirmation`, async (t) => {
    const root = await fixtureContext.temporaryStorage(t);
    const oldNodes = fixtureContext.hierarchy(
      { pageId: fixtureContext.ROOT_ID, parentPageId: null, title: "Project" },
      { pageId: "known", parentPageId: fixtureContext.ROOT_ID, title: "Known" },
    );
    const records = new Map(oldNodes.map((node) => [node.pageId, fixtureContext.pageRecord(node.pageId, node.title, "r1")]));
    await fixtureContext.seedProject(root, oldNodes, records);
    const discovery = fixtureContext.fakeDiscovery([oldNodes[0]], {
      complete: false,
      failures: [{ ...failure, pageId: "known", parentPageId: fixtureContext.ROOT_ID }],
    });
    const result = await fixtureContext.engineFor({ reader: fixtureContext.fakeReader(records), discovery })
      .run(fixtureContext.request(root, fixtureContext.SYNC_MODES.FULL));
    fixtureContext.assert.deepEqual(result.removalCandidates, []);
    fixtureContext.assert.equal(result.summary.removalCandidates, 0);
  });
}


fixtureContext.test("a changed page reuses a valid committed asset without downloading it", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const nodes = fixtureContext.hierarchy();
  const oldRecords = new Map([[fixtureContext.ROOT_ID, fixtureContext.pageRecord(fixtureContext.ROOT_ID, "Project", "r1", [fixtureContext.image("asset-block")])]]);
  await fixtureContext.seedProject(root, nodes, oldRecords);
  const current = new Map([[fixtureContext.ROOT_ID, fixtureContext.pageRecord(fixtureContext.ROOT_ID, "Project", "r2", [
    fixtureContext.paragraph("new-text", "Changed text"),
    fixtureContext.image("asset-block"),
  ])]]);
  const assets = fixtureContext.fakeAssets();

  const result = await fixtureContext.engineFor({ reader: fixtureContext.fakeReader(current), assets })
    .run(fixtureContext.request(root, fixtureContext.SYNC_MODES.INCREMENTAL));

  fixtureContext.assert.equal(result.outcome, "success");
  fixtureContext.assert.deepEqual(assets.calls, []);
  fixtureContext.assert.deepEqual(
    await fixtureContext.fs.readFile(fixtureContext.path.join(root, "assets", "diagram.png")),
    Buffer.from("asset:asset-block:seed"),
  );
});


fixtureContext.test("page assets use Asset Retriever, final reference context, and Safe Commit", async (t) => {
  const root = await fixtureContext.temporaryStorage(t);
  const nodes = fixtureContext.hierarchy();
  const records = new Map([[fixtureContext.ROOT_ID, fixtureContext.pageRecord(
    fixtureContext.ROOT_ID,
    "Project",
    "r1",
    [fixtureContext.image("asset-block", "private diagram.png")],
  )]]);
  const notionCalls = [];
  const downloadCalls = [];
  const assets = new fixtureContext.AssetRetriever({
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
  const result = await fixtureContext.engineFor({
    reader: fixtureContext.fakeReader(records),
    discovery: fixtureContext.fakeDiscovery(nodes),
    assets,
  }).run(fixtureContext.request(root, fixtureContext.SYNC_MODES.FULL));
  const value = await fixtureContext.manifest(root);
  const entry = fixtureContext.manifestPage(value, fixtureContext.ROOT_ID);
  const markdown = await fixtureContext.fs.readFile(fixtureContext.path.join(root, entry.targetRelativePath), "utf8");

  fixtureContext.assert.equal(result.outcome, "success");
  fixtureContext.assert.deepEqual(notionCalls, ["asset-block"]);
  fixtureContext.assert.equal(downloadCalls.length, 1);
  fixtureContext.assert.match(markdown, /assets\/private%20diagram\.png/);
  fixtureContext.assert.equal(fixtureContext.createHash("sha256").update(markdown).digest("hex"), entry.generatedHash);
  fixtureContext.assert.equal(entry.sourceMap.markdownHash, entry.generatedHash);
  fixtureContext.assert.deepEqual(
    await fixtureContext.fs.readFile(fixtureContext.path.join(root, entry.assets.find((asset) => asset.required).targetRelativePath)),
    Buffer.from("downloaded bytes"),
  );
});
