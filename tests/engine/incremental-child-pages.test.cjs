/*
 * Purpose: Checks incremental child pages behavior with isolated fixtures and controlled external boundaries.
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
const { createStorage } = require("../helpers/native-storage.cjs");

const child = (id) => ({ id, type: "child_page", has_children: true, child_page: { title: id } });
const paragraph = (id, text) => ({ id, type: "paragraph", has_children: false,
  paragraph: { rich_text: [{ type: "text", text: { content: text } }] } });
const response = (results, next = null) => ({ results, has_more: next !== null, next_cursor: next });

async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "docnest-child-pages-")));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const records = new Map([["root", { revision: "r1", blocks: [paragraph("body-root", "Original")] }]]);
  const calls = { metadata: [], blocks: [], discovery: 0 };
  const controls = { metadataFailure: null, contentFailure: null, commitFailure: null, onDiscover: null, onBlocks: null };
  const reader = new NotionReader({ maxRetries: 0, api: {
    async retrievePage({ pageId }) {
      calls.metadata.push(pageId);
      if (pageId === controls.metadataFailure || !records.has(pageId)) {
        throw Object.assign(new Error("Synthetic inaccessible page"), { status: 404 });
      }
      return { id: pageId, last_edited_time: records.get(pageId).revision,
        properties: { title: { type: "title", title: [{ plain_text: pageId }] } } };
    },
    async listBlockChildren({ blockId, startCursor }) {
      calls.blocks.push([blockId, startCursor]);
      await controls.onBlocks?.(blockId);
      if (blockId === controls.contentFailure) throw new Error("Synthetic content failure");
      const record = records.get(blockId);
      return record?.pages ? record.pages.get(startCursor || "first") : response(record?.blocks || []);
    },
  } });
  const discovery = new NotionHierarchyDiscovery({ reader });
  const storage = createStorage({ notionAuthoritative: true });
  const commitBundle = storage.commitBundle.bind(storage);
  storage.commitBundle = async (input) => {
    if (input.candidate.pageId === controls.commitFailure) {
      throw Object.assign(new Error("Synthetic safe publication failure"), { code: "STORAGE_UNAVAILABLE" });
    }
    return commitBundle(input);
  };
  const engine = new SyncEngine({ reader, storage,
    hierarchyDiscovery: { async discover(...args) {
      calls.discovery += 1;
      const result = await discovery.discover(...args);
      await controls.onDiscover?.();
      return result;
    } },
    assetRetriever: { async retrieve() { throw new Error("No assets expected"); } },
  });
  const run = (mode = "incremental", signal) => engine.run({ storageRoot: root, projectId: "project",
    rootPageId: "root", mode, signal });
  const snapshot = () => storage.load({ storageRoot: root, projectId: "project", rootPageId: "root" });
  const markdown = async (id) => {
    const item = (await snapshot()).pages.find((page) => page.entry.pageId === id);
    assert.ok(item, `Missing committed page ${id}`);
    return fs.readFile(path.join(root, item.entry.targetRelativePath), "utf8");
  };
  const add = (id = "child", parent = "root") => {
    records.set(id, { revision: "r1", blocks: [paragraph(`body-${id}`, `Content ${id}`)] });
    records.get(parent).blocks.push(child(id));
    records.get(parent).revision = "r2";
  };
  assert.equal((await run("full")).outcome, "success");
  calls.metadata.length = 0; calls.blocks.length = 0; calls.discovery = 0;
  return { root, records, calls, controls, storage, reader, run, snapshot, markdown, add };
}

test("Full then Incremental imports a new child and persists its ID, path and parent reference", async (t) => {
  const f = await fixture(t);
  f.add();
  const before = (await f.snapshot()).project;
  const result = await f.run();
  assert.equal(result.outcome, "success", JSON.stringify(result));
  assert.equal(f.calls.discovery, 1);
  assert.equal(result.pages.find((page) => page.pageId === "child").classification, "new");
  assert.match(await f.markdown("child"), /Content child/);
  assert.match(await f.markdown("root"), /\[child\]\(child\/index.md\)/);
  const after = await f.snapshot();
  assert.equal(after.pages.find((page) => page.entry.pageId === "child").entry.targetRelativePath, "child/index.md");
  assert.deepEqual(after.project.authoritativeHierarchy.find((page) => page.pageId === "child"),
    { pageId: "child", parentPageId: "root", title: "child" });
  assert.deepEqual(after.project.content.find((page) => page.pageId === "root").pageReferenceIds, ["child"]);
  assert.equal(after.project.lastFullReconciliationAt, before.lastFullReconciliationAt);
  assert.equal(after.project.lastHierarchyDiscovery.complete, true);
  assert.deepEqual(result.removalCandidates, []);
});

test("Incremental recursively writes a new child and grandchild using one discovery", async (t) => {
  const f = await fixture(t);
  f.add(); f.add("grandchild", "child");
  assert.equal((await f.run()).outcome, "success");
  assert.equal(f.calls.discovery, 1);
  assert.match(await f.markdown("child"), /\[grandchild\]\(grandchild\/index.md\)/);
  assert.match(await f.markdown("grandchild"), /Content grandchild/);
  assert.equal((await f.snapshot()).pages.find((page) => page.entry.pageId === "grandchild").entry.targetRelativePath,
    "child/grandchild/index.md");
});

test("Incremental finds a child inside a supported nested toggle", async (t) => {
  const f = await fixture(t);
  f.add();
  f.records.get("root").blocks.pop();
  f.records.get("root").blocks.push({ id: "toggle", type: "toggle", has_children: true,
    toggle: { rich_text: [{ type: "text", text: { content: "Nested" } }] } });
  f.records.set("toggle", { blocks: [child("child")] });
  assert.equal((await f.run()).outcome, "success");
  assert.match(await f.markdown("root"), /\[child\]\(child\/index.md\)/);
  assert.match(await f.markdown("child"), /Content child/);
  assert.equal((await f.snapshot()).project.authoritativeHierarchy.find((page) => page.pageId === "child").parentPageId, "root");
});

test("Incremental child discovery consumes later block pagination results", async (t) => {
  const f = await fixture(t);
  f.add();
  f.records.get("root").pages = new Map([
    ["first", response([paragraph("first", "First page")], "second")],
    ["second", response([child("child")])],
  ]);
  assert.equal((await f.run()).outcome, "success");
  assert.match(await f.markdown("child"), /Content child/);
  assert.ok(f.calls.blocks.some(([id, cursor]) => id === "root" && cursor === "second"));
});

test("ordinary Incremental edits and unchanged runs avoid hierarchy discovery and duplicate reads", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.run()).summary.unchanged, 1);
  assert.deepEqual(f.calls.metadata, ["root"]);
  assert.deepEqual(f.calls.blocks, []);
  f.calls.metadata.length = 0;
  f.records.get("root").revision = "r2";
  f.records.get("root").blocks = [paragraph("edited", "Updated body")];
  assert.equal((await f.run()).outcome, "success");
  assert.match(await f.markdown("root"), /Updated body/);
  assert.equal(f.calls.discovery, 0);
  assert.deepEqual(f.calls.metadata, ["root", "root"]); // check + complete read
  assert.deepEqual(f.calls.blocks, [["root", undefined]]);
});

for (const failure of ["metadataFailure", "contentFailure", "commitFailure"]) {
  test(`new child ${failure} prevents success, preserves old files and retries`, async (t) => {
    const f = await fixture(t);
    const original = await f.markdown("root");
    f.add();
    if (failure === "contentFailure") f.controls.onDiscover = () => { f.controls.contentFailure = "child"; };
    else f.controls[failure] = "child";
    const result = await f.run();
    assert.notEqual(result.outcome, "success", JSON.stringify(result));
    assert.ok(result.failures.some((item) => item.pageId === "child"));
    assert.deepEqual(result.removalCandidates, []);
    const failed = await f.snapshot();
    if (failure === "metadataFailure") {
      assert.equal(await f.markdown("root"), original);
      assert.equal(failed.project.content.find((page) => page.pageId === "root").revision, "r1");
    } else {
      assert.ok(failed.project.authoritativeHierarchy.some((page) => page.pageId === "child"));
    }
    assert.equal(failed.pages.some((page) => page.entry.pageId === "child"), false);
    f.controls.metadataFailure = null; f.controls.contentFailure = null; f.controls.commitFailure = null;
    f.controls.onDiscover = null;
    assert.equal((await f.run()).outcome, "success");
    assert.match(await f.markdown("child"), /Content child/);
    assert.match(await f.markdown("root"), /\[child\]\(child\/index.md\)/);
  });
}

test("external Notion links neither trigger hierarchy discovery nor import external pages", async (t) => {
  const f = await fixture(t);
  f.records.get("root").revision = "r2";
  f.records.get("root").blocks.push({ id: "external-link-block", type: "link_to_page", has_children: false,
    link_to_page: { type: "page_id", page_id: "external-page" } });
  assert.equal((await f.run()).outcome, "success");
  assert.equal(f.calls.discovery, 0);
  assert.equal(f.calls.metadata.includes("external-page"), false);
  assert.equal((await f.snapshot()).pages.length, 1);
  // An actual child elsewhere in the same change still excludes external links.
  f.add();
  f.records.get("root").revision = "r3";
  assert.equal((await f.run()).outcome, "success");
  assert.equal(f.calls.discovery, 1);
  assert.equal(f.calls.metadata.includes("external-page"), false);
  assert.deepEqual((await f.snapshot()).pages.map((page) => page.entry.pageId).sort(), ["child", "root"]);
});

test("unchanged-parent discovery remains deferred to Refresh Hierarchy", async (t) => {
  const f = await fixture(t);
  f.add(); f.records.get("root").revision = "r1";
  assert.equal((await f.run()).summary.unchanged, 1);
  assert.equal(f.calls.discovery, 0);
  assert.deepEqual(f.calls.blocks, []);
  assert.equal((await f.snapshot()).pages.length, 1);
  assert.equal((await f.run("refresh_hierarchy")).outcome, "success");
  assert.match(await f.markdown("child"), /Content child/);
  // Existing Refresh behavior downloads the child but still reuses the parent's
  // unchanged content when that content had no saved reference to the new ID.
  assert.doesNotMatch(await f.markdown("root"), /\[child\]/);
});

test("canceled child discovery keeps the parent revision available for retry", async (t) => {
  const f = await fixture(t);
  const controller = new AbortController();
  f.add();
  f.controls.onBlocks = (id) => { if (id === "child") controller.abort(); };
  const result = await f.run("incremental", controller.signal);
  assert.equal(result.outcome, "canceled");
  assert.equal((await f.snapshot()).project.content.find((page) => page.pageId === "root").revision, "r1");
  f.controls.onBlocks = null;
  assert.equal((await f.run()).outcome, "success");
  assert.match(await f.markdown("child"), /Content child/);
});

test("a child no longer verifiable under the project is not imported or marked successful", async (t) => {
  const f = await fixture(t);
  f.add();
  let rootReads = 0;
  f.controls.onBlocks = (id) => {
    if (id === "root" && ++rootReads === 2) f.records.get("root").blocks.pop();
  };
  const result = await f.run();
  assert.notEqual(result.outcome, "success");
  assert.ok(result.failures.some((failure) => failure.stage === "hierarchy_discovery"));
  assert.equal((await f.snapshot()).pages.length, 1);
  assert.equal((await f.snapshot()).project.content[0].revision, "r1");
});

test("failure to revoke old removal authority aborts before publishing new content", async (t) => {
  const f = await fixture(t);
  const original = await f.markdown("root");
  f.add();
  f.storage.saveProjectState = async () => ({ status: "failed" });
  const result = await f.run();
  assert.equal(result.outcome, "failed");
  assert.equal(result.summary.committed, 0);
  assert.equal(f.calls.discovery, 0);
  assert.equal(await f.markdown("root"), original);
});

test("verified reappearance supersedes an old pending Full removal without deleting the page", async (t) => {
  const f = await fixture(t);
  f.add();
  assert.equal((await f.run("full")).outcome, "success");
  f.records.get("root").blocks.pop();
  f.records.get("root").revision = "r3";
  const absent = await f.run("full");
  assert.equal(absent.outcome, "success");
  assert.equal(absent.removalCandidates.length, 1);
  f.records.get("root").blocks.push(child("child"));
  f.records.get("root").revision = "r4";
  assert.equal((await f.run()).outcome, "success");
  assert.match(await f.markdown("child"), /Content child/);
  assert.match(await f.markdown("root"), /\[child\]\(child\/index.md\)/);
  const removal = await f.storage.applyRemovalCandidate({ storageRoot: f.root, candidate: absent.removalCandidates[0] });
  assert.notEqual(removal.status, "removed");
  assert.match(await f.markdown("child"), /Content child/);
  assert.ok((await f.snapshot()).project.authoritativeHierarchy.some((page) => page.pageId === "child"));
});


// V1.0.1 stale-manifest regression: these fixtures never touch a real mirror.
test("verified A/B/C membership excludes historical D before and after Refresh, preserving D", async (t) => {
  const f = await fixture(t);
  f.add("B"); f.add("C"); f.add("D");
  assert.equal((await f.run("full")).outcome, "success");
  const before = (await f.snapshot()).pages.find((p) => p.entry.pageId === "D").entry;
  const bytes = await f.markdown("D");
  f.records.get("root").blocks = [child("B"), child("C")];
  f.records.get("root").revision = "r3";
  f.records.delete("D");
  assert.equal((await f.run("refresh_hierarchy")).outcome, "success");
  for (const mode of ["incremental", "refresh_hierarchy", "incremental"]) {
    f.calls.metadata.length = 0;
    const result = await f.run(mode);
    assert.equal(result.outcome, "success", JSON.stringify(result));
    assert.equal(f.calls.metadata.includes("D"), false);
    assert.deepEqual(result.removalCandidates, []);
    assert.equal(await f.markdown("D"), bytes);
    assert.deepEqual((await f.snapshot()).pages.find((p) => p.entry.pageId === "D").entry, before);
  }
});

for (const evidence of [null, { complete: false, completedAt: "2026-01-01T00:00:00.000Z" },
  { complete: true, completedAt: "invalid" }, { complete: true, completedAt: "2999-01-01T00:00:00.000Z" }]) {
  test(`missing/incomplete/invalid hierarchy evidence uses conservative union: ${JSON.stringify(evidence)}`, async (t) => {
    const f = await fixture(t);
    f.add("D"); await f.run("full");
    f.records.get("root").blocks.pop();
    await f.run("refresh_hierarchy");
    const snapshot = await f.snapshot();
    await f.storage.saveProjectState({ storageRoot: f.root,
      project: { ...snapshot.project, lastHierarchyDiscovery: evidence } });
    f.controls.metadataFailure = "D";
    f.calls.metadata.length = 0;
    const bytes = await f.markdown("D");
    const result = await f.run();
    assert.ok(f.calls.metadata.includes("D"));
    assert.notEqual(result.outcome, "success");
    assert.deepEqual(result.removalCandidates, []);
    assert.equal(await f.markdown("D"), bytes);
  });
}

test("incomplete Refresh revokes membership authority and preserves existing output", async (t) => {
  const f = await fixture(t);
  f.add("D"); await f.run("full");
  const bytes = await f.markdown("D");
  f.controls.metadataFailure = "D";
  assert.notEqual((await f.run("refresh_hierarchy")).outcome, "success");
  assert.equal((await f.snapshot()).project.lastHierarchyDiscovery.complete, false);
  f.calls.metadata.length = 0;
  const result = await f.run();
  assert.ok(f.calls.metadata.includes("D"));
  assert.deepEqual(result.removalCandidates, []);
  assert.equal(await f.markdown("D"), bytes);
});

test("moving a page inside the hierarchy retains its ID; moving outside preserves its local file", async (t) => {
  const f = await fixture(t);
  f.add("B"); f.add("D"); await f.run("full");
  f.records.get("root").blocks = [child("B")];
  f.records.get("B").blocks.push(child("D"));
  assert.equal((await f.run("refresh_hierarchy")).outcome, "success");
  assert.equal((await f.snapshot()).project.authoritativeHierarchy.find((p) => p.pageId === "D").parentPageId, "B");
  assert.equal((await f.run()).outcome, "success");
  const bytes = await f.markdown("D");
  f.records.get("B").blocks.pop();
  await f.run("refresh_hierarchy");
  f.calls.metadata.length = 0;
  assert.equal((await f.run()).outcome, "success");
  assert.equal(f.calls.metadata.includes("D"), false);
  assert.equal(await f.markdown("D"), bytes);
});

test("recreated same-title page never substitutes the historical ID or cleans it up in Incremental", async (t) => {
  const f = await fixture(t);
  f.add("old"); await f.run("full");
  const bytes = await f.markdown("old");
  f.records.get("root").blocks.pop();
  f.records.delete("old");
  f.add("replacement");
  const retrieve = f.reader.api.retrievePage;
  f.reader.api.retrievePage = async (input) => {
    const page = await retrieve(input);
    if (input.pageId === "replacement") page.properties.title.title = [{ plain_text: "old" }];
    return page;
  };
  // Same path ownership is safely refused until an explicit Full reconciliation.
  assert.notEqual((await f.run("refresh_hierarchy")).outcome, "success");
  // Publication collided with the old managed path. The incomplete success
  // marker cannot exclude history; the conservative union preserves both IDs.
  assert.equal((await f.snapshot()).project.lastHierarchyDiscovery.complete, false);
  f.calls.metadata.length = 0;
  const result = await f.run();
  assert.equal(f.calls.metadata.includes("old"), true);
  assert.ok(f.calls.metadata.includes("replacement"));
  assert.deepEqual(result.removalCandidates, []);
  assert.equal(await f.markdown("old"), bytes);
});

for (const failure of [{ status: 403, code: "restricted_resource" }, { status: 404, code: "object_not_found" },
  { status: 503, code: "service_unavailable" }, { archived: true }, { in_trash: true }]) {
  test(`real API failure evidence preserves files without Incremental cleanup: ${JSON.stringify(failure)}`, async (t) => {
    const f = await fixture(t);
    const bytes = await f.markdown("root");
    const retrieve = f.reader.api.retrievePage;
    f.reader.api.retrievePage = async (input) => {
      if (failure.status) throw Object.assign(new Error("PRIVATE CONTENT secret_token"), failure,
        { body: { content: "PRIVATE CONTENT" }, headers: { authorization: "secret_token" } });
      return { ...await retrieve(input), ...failure };
    };
    const result = await f.run();
    assert.notEqual(result.outcome, "success");
    assert.equal(result.failures[0].pageId, "root");
    assert.equal(result.failures[0].httpStatus, failure.status);
    assert.equal(result.failures[0].notionCode, failure.code);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE CONTENT|secret_token|authorization/);
    assert.deepEqual(result.removalCandidates, []);
    assert.equal(await f.markdown("root"), bytes);
  });
}
