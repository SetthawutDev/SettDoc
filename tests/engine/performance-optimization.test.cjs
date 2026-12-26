/*
 * Purpose: Checks performance optimization behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { SyncEngine } = require("../../packages/sync-core/src/sync-engine.cjs");
const { NotionReader } = require("../../packages/sync-core/src/notion-reader.cjs");
const { NotionHierarchyDiscovery } = require("../../packages/sync-core/src/notion-hierarchy-discovery.cjs");
const { SafeTransactionMetadataStore } = require("../../packages/storage/src/safe-transaction-metadata.cjs");
const { SafeSinglePageCommitter } = require("../../packages/storage/src/safe-single-page-commit.cjs");
const { withJournalReadCache, withJournalRead } = require("../../packages/storage/src/journal-read-cache.cjs");
const { createStorage, nativeFilesystem } = require("../helpers/native-storage.cjs");
const paragraph = (id, text) => ({ id, type: "paragraph", has_children: false,
  paragraph: { rich_text: [{ type: "text", text: { content: text } }] } });
const list = (results, cursor = null) => ({ results, has_more: cursor !== null, next_cursor: cursor });
async function directory(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "docnest-performance-test-")));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}
async function fixture(t, change = () => {}) {
  const root = await directory(t), calls = { metadata: [], blocks: [] };
  const controls = { revision: "r1", text: "Original content", inaccessible: false, incomplete: false, afterDiscovery: null };
  const reader = new NotionReader({ maxRetries: 0, api: {
    async retrievePage({ pageId }) {
      calls.metadata.push(pageId);
      if (controls.inaccessible) throw Object.assign(new Error("Synthetic inaccessible"), { status: 403 });
      return { id: pageId, last_edited_time: controls.revision,
        properties: { title: { type: "title", title: [{ plain_text: pageId }] } } };
    },
    async listBlockChildren({ blockId, startCursor }) {
      calls.blocks.push([blockId, startCursor]);
      if (controls.incomplete && startCursor) throw Object.assign(new Error("Synthetic missing pagination"), { status: 404 });
      if (blockId === "root") return startCursor ? list([{ id: "toggle", type: "toggle", has_children: true,
        toggle: { rich_text: [{ type: "text", text: { content: "Nested" } }] } }]) : list([paragraph("body", controls.text)], "later");
      if (blockId === "toggle") return list([{ id: "child", type: "child_page", has_children: false, child_page: { title: "child" } }]);
      return list([paragraph("child-body", controls.text)]);
    },
  } });
  const discovery = new NotionHierarchyDiscovery({ reader });
  const engine = new SyncEngine({ reader, storage: createStorage({ notionAuthoritative: true }),
    hierarchyDiscovery: { async discover(...args) {
      const value = await discovery.discover(...args);
      await controls.afterDiscovery?.();
      return value;
    } }, assetRetriever: { async retrieve() { throw new Error("No fixture assets"); } } });
  change(controls);
  const run = () => engine.run({ storageRoot: root, projectId: "project", rootPageId: "root", mode: "full" });
  return { root, reader, calls, controls, run };
}
test("Full reuses complete nested paginated discovery reads and fresh metadata", async t => {
  const f = await fixture(t);
  assert.equal((await f.run()).outcome, "success");
  assert.equal(f.calls.blocks.length, 4); // two root pages, toggle, child
  assert.equal(f.calls.metadata.length, 4); // discovery + fresh revision check per page
  assert.match(await fs.readFile(path.join(f.root, "index.md"), "utf8"), /Original content/);
  assert.match(await fs.readFile(path.join(f.root, "index.md"), "utf8"), /child\/index.md/);
  assert.match(await fs.readFile(path.join(f.root, "child/index.md"), "utf8"), /Original content/);
});
test("a revision change after discovery forces fresh content reads", async t => {
  const f = await fixture(t, c => { c.afterDiscovery = () => { c.revision = "r2"; c.text = "Updated content"; }; });
  assert.equal((await f.run()).outcome, "success");
  assert.equal(f.calls.blocks.length, 8);
  assert.match(await fs.readFile(path.join(f.root, "index.md"), "utf8"), /Updated content/);
  assert.match(await fs.readFile(path.join(f.root, "child/index.md"), "utf8"), /Updated content/);
});
test("each Full discovers fresh content even at the same revision; unchanged output retains existing behavior", async t => {
  const f = await fixture(t);
  assert.equal((await f.run()).outcome, "success");
  f.controls.text = "Content from the next run";
  const result = await f.run();
  assert.equal(result.outcome, "success");
  assert.equal(f.calls.blocks.length, 8);
  assert.equal(result.summary.unchanged, 2);
  assert.match(await fs.readFile(path.join(f.root, "index.md"), "utf8"), /Original content/);
});
test("incomplete pagination cannot authorize output deletion or cache partial page content", async t => {
  const f = await fixture(t);
  assert.equal((await f.run()).outcome, "success");
  const bytes = await fs.readFile(path.join(f.root, "index.md"));
  f.controls.incomplete = true;
  const result = await f.run();
  assert.notEqual(result.outcome, "success");
  assert.deepEqual(result.removalCandidates, []);
  assert.ok((await fs.readFile(path.join(f.root, "index.md"))).equals(bytes));
});
test("fresh inaccessible metadata prevents use of cached discovery content", async t => {
  const f = await fixture(t, c => { c.afterDiscovery = () => { c.inaccessible = true; }; });
  const result = await f.run();
  assert.notEqual(result.outcome, "success");
  assert.equal(result.summary.committed, 0);
  assert.deepEqual(result.removalCandidates, []);
  assert.ok(result.failures.some(failure => failure.httpStatus === 403));
});
test("cached blocks still obey cancellation", async () => {
  const controller = new AbortController();
  const reader = new NotionReader({ api: {
    async retrievePage() { return { id: "root", last_edited_time: "r1", properties: { title: { type: "title", title: [] } } }; },
    async listBlockChildren() { return list([paragraph("body", "Content")]); },
  } });
  await reader.withRunCache(async () => {
    const metadata = await reader.retrievePage("root");
    await reader.captureDiscoveryPage("root", metadata, async () => { await reader.listAllChildren("root"); return true; });
    controller.abort();
    await assert.rejects(reader.readPage("root", { signal: controller.signal }), error => error.code === "canceled");
  });
});
test("completed or failed runs release temporary responses even if an async context remains referenced", async () => {
  const reader = new NotionReader({ api: {
    async retrievePage() { return { id: "root", last_edited_time: "r1", properties: { title: { type: "title", title: [] } } }; },
    async listBlockChildren() { return list([paragraph("body", "Content")]); },
  } });
  for (const fail of [false, true]) {
    let retained, containers;
    const operation = reader.withRunCache(async () => {
      const metadata = await reader.retrievePage("root");
      await reader.captureDiscoveryPage("root", metadata, async () => { await reader.listAllChildren("root"); return true; });
      retained = reader.readRuns.getStore();
      containers = retained.pages.get("root").containers;
      assert.equal(containers.size, 1);
      if (fail) throw new Error("Synthetic interrupted run");
    });
    if (fail) await assert.rejects(operation);
    else await operation;
    assert.equal(retained.pages.size, 0);
    assert.equal(retained.metadata.size, 0);
    assert.equal(containers.size, 0);
  }
});
async function journal(t) {
  const root = await directory(t), dir = ".docnest/transactions/mock", relative = `${dir}/0001-prepared.json`;
  await fs.mkdir(path.join(root, dir), { recursive: true });
  await fs.writeFile(path.join(root, relative), '{"value":1}\n');
  const safe = nativeFilesystem(root), inspections = [];
  const inspect = safe.inspectEntry.bind(safe);
  safe.inspectEntry = async relative => { inspections.push(relative); return inspect(relative); };
  const metadata = new SafeTransactionMetadataStore({ safeFilesystemFactory: () => safe });
  const read = () => withJournalRead(root, dir, safe, () => metadata.observeFile(root, relative, safe));
  return { root, dir, relative, file: path.join(root, relative), inspections, read };
}
test("journal reuse reads and hashes current bytes while eliminating repeated native leaf inspections", async t => {
  const f = await journal(t);
  await withJournalReadCache(f.root, async () => {
    assert.equal((await f.read()).bytes.toString(), '{"value":1}\n');
    assert.equal((await f.read()).bytes.toString(), '{"value":1}\n');
    assert.equal(f.inspections.filter(p => p === f.relative).length, 2);
    await fs.writeFile(f.file, '{"value":2}\n'); // same length, same inode
    assert.equal((await f.read()).bytes.toString(), '{"value":2}\n');
    assert.equal(f.inspections.filter(p => p === f.relative).length, 4);
  });
  await f.read(); // proof cannot cross the run boundary
  assert.equal(f.inspections.filter(p => p === f.relative).length, 6);
});
test("replacing a journal record invalidates its cached inode evidence", async t => {
  const f = await journal(t);
  await withJournalReadCache(f.root, async () => {
    await f.read();
    await fs.writeFile(f.file + ".new", '{"value":1}\n');
    await fs.rename(f.file + ".new", f.file);
    await f.read();
    assert.equal(f.inspections.filter(p => p === f.relative).length, 4);
  });
});
for (const kind of ["symlink", "hardlink"]) test(`journal reuse rejects a ${kind} introduced after verification`, async t => {
  const f = await journal(t);
  await withJournalReadCache(f.root, async () => {
    await f.read();
    const outside = path.join(f.root, "other.json");
    if (kind === "symlink") {
      await fs.rename(f.file, outside);
      await fs.symlink(outside, f.file);
    } else await fs.link(f.file, outside);
    await assert.rejects(f.read());
  });
});

test("invalid direct bundle requests are rejected before recovery can mutate storage", async t => {
  const root = await directory(t);
  const committer = new SafeSinglePageCommitter({ safeFilesystemFactory: nativeFilesystem });
  let recoveries = 0;
  committer.recover = async () => { recoveries++; return []; };
  await assert.rejects(committer.commitBundle({ storageRoot: root,
    bundle: { page: { targetRelativePath: "../escape.md" }, plan: { pageRelativeMarkdownPath: "index.md", assets: [] } } }));
  assert.equal(recoveries, 0);
  assert.deepEqual(await fs.readdir(root), []);
});
