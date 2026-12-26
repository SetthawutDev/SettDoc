/*
 * Purpose: Checks notion hierarchy discovery behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const nodeFs = require("node:fs");

const {
  NotionHierarchyDiscovery,
} = require("../../packages/sync-core/src/notion-hierarchy-discovery.cjs");
const {
  createNotionApiAdapter,
} = require("../../packages/sync-core/src/notion-reader.cjs");
const {
  createProjectHierarchy,
  planHierarchyPaths,
} = require("../../packages/sync-core/src/hierarchy-path-planner.cjs");

function notionText(text) {
  return {
    type: "text",
    plain_text: text,
    text: { content: text },
    annotations: {
      bold: false,
      italic: false,
      strikethrough: false,
      underline: false,
      code: false,
      color: "default",
    },
  };
}

function notionPage(pageId, title) {
  const titleParts = Array.isArray(title) ? title : [title];
  return {
    object: "page",
    id: pageId,
    properties: {
      Name: { type: "title", title: titleParts.map(notionText) },
    },
  };
}

function childPage(pageId, title = pageId) {
  return {
    object: "block",
    id: pageId,
    type: "child_page",
    has_children: true,
    child_page: { title },
  };
}

function container(blockId, type = "toggle") {
  return {
    object: "block",
    id: blockId,
    type,
    has_children: true,
    [type]: {},
  };
}

function linkToPage(blockId, targetPageId) {
  return {
    object: "block",
    id: blockId,
    type: "link_to_page",
    has_children: false,
    link_to_page: { type: "page_id", page_id: targetPageId },
  };
}

function childDatabase(databaseId) {
  return {
    object: "block",
    id: databaseId,
    type: "child_database",
    has_children: true,
    child_database: { title: "Database" },
  };
}

function response(results, options = {}) {
  return {
    results,
    has_more: options.hasMore === true,
    next_cursor: options.nextCursor ?? null,
  };
}

function fakeApi(options = {}) {
  const pages = options.pages || new Map();
  const blocks = options.blocks || new Map();
  const calls = { retrieve: [], list: [] };
  return {
    calls,
    api: {
      async retrievePage(request) {
        calls.retrieve.push(request);
        if (options.onRetrieve) return options.onRetrieve(request, calls.retrieve.length);
        const value = pages.get(request.pageId);
        if (value instanceof Error) throw value;
        return value;
      },
      async listBlockChildren(request) {
        calls.list.push(request);
        if (options.onList) return options.onList(request, calls.list.length);
        const key = `${request.blockId}:${request.startCursor || "first"}`;
        const value = blocks.get(key);
        if (value instanceof Error) throw value;
        return value || response([]);
      },
    },
  };
}

function discoveryFor(api, options = {}) {
  return new NotionHierarchyDiscovery({ api, maxRetries: 0, ...options });
}

function node(result, pageId) {
  const found = result.nodes.find((entry) => entry.pageId === pageId);
  assert.ok(found, `missing discovered node ${pageId}`);
  return found;
}

test("discovers a root-only project completely", async () => {
  const fake = fakeApi({ pages: new Map([["root", notionPage("root", "Project")]]) });
  const result = await discoveryFor(fake.api).discover("root");

  assert.equal(result.rootPageId, "root");
  assert.equal(result.complete, true);
  assert.deepEqual(result.nodes, [{ pageId: "root", parentPageId: null, title: "Project" }]);
  assert.deepEqual(result.failures, []);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.nodes), true);
  assert.equal(Object.isFrozen(result.nodes[0]), true);
});

test("discovers root and direct child pages", async () => {
  const pages = new Map([
    ["root", notionPage("root", "Project")],
    ["child-a", notionPage("child-a", "Architecture")],
    ["child-b", notionPage("child-b", "Backend")],
  ]);
  const blocks = new Map([
    ["root:first", response([childPage("child-a"), childPage("child-b")])],
  ]);
  const result = await discoveryFor(fakeApi({ pages, blocks }).api).discover("root");

  assert.equal(result.complete, true);
  assert.equal(node(result, "child-a").parentPageId, "root");
  assert.equal(node(result, "child-b").parentPageId, "root");
});

test("discovers multiple hierarchy levels through child-bearing containers", async () => {
  const pages = new Map([
    ["root", notionPage("root", "Project")],
    ["architecture", notionPage("architecture", "Architecture")],
    ["backend", notionPage("backend", "Backend")],
  ]);
  const blocks = new Map([
    ["root:first", response([container("toggle-1")])],
    ["toggle-1:first", response([childPage("architecture")])],
    ["architecture:first", response([childPage("backend")])],
  ]);
  const result = await discoveryFor(fakeApi({ pages, blocks }).api).discover("root");

  assert.equal(result.complete, true);
  assert.equal(node(result, "architecture").parentPageId, "root");
  assert.equal(node(result, "backend").parentPageId, "architecture");
});

test("sibling API ordering does not affect the semantic result", async () => {
  const pages = new Map([
    ["root", notionPage("root", "Project")],
    ["a", notionPage("a", "Same")],
    ["z", notionPage("z", "Same")],
  ]);
  const first = await discoveryFor(fakeApi({
    pages,
    blocks: new Map([["root:first", response([childPage("z"), childPage("a")])]]),
  }).api).discover("root");
  const second = await discoveryFor(fakeApi({
    pages,
    blocks: new Map([["root:first", response([childPage("a"), childPage("z")])]]),
  }).api).discover("root");

  assert.deepEqual(first, second);
});

test("consumes every pagination page when discovering children", async () => {
  const pages = new Map([
    ["root", notionPage("root", "Project")],
    ["child-a", notionPage("child-a", "A")],
    ["child-b", notionPage("child-b", "B")],
  ]);
  const blocks = new Map([
    ["root:first", response([childPage("child-a")], { hasMore: true, nextCursor: "cursor-2" })],
    ["root:cursor-2", response([childPage("child-b")])],
  ]);
  const fake = fakeApi({ pages, blocks });
  const result = await discoveryFor(fake.api).discover("root");

  assert.equal(result.complete, true);
  assert.deepEqual(result.nodes.map((entry) => entry.pageId), ["child-a", "child-b", "root"]);
  assert.deepEqual(
    fake.calls.list.filter((call) => call.blockId === "root").map((call) => call.startCursor),
    [undefined, "cursor-2"],
  );
});

test("repeated pagination cursors preserve positives but mark discovery incomplete", async () => {
  const pages = new Map([
    ["root", notionPage("root", "Project")],
    ["child", notionPage("child", "Child")],
  ]);
  const fake = fakeApi({
    pages,
    onList(request) {
      if (request.blockId === "root" && !request.startCursor) {
        return response([childPage("child")], { hasMore: true, nextCursor: "repeat" });
      }
      if (request.blockId === "root") {
        return response([], { hasMore: true, nextCursor: "repeat" });
      }
      return response([]);
    },
  });
  const result = await discoveryFor(fake.api).discover("root");

  assert.equal(result.complete, false);
  assert.ok(result.nodes.some((entry) => entry.pageId === "child"));
  assert.ok(result.failures.some((failure) => failure.code === "malformed_response"));
  assert.equal(fake.calls.list.filter((call) => call.blockId === "root").length, 2);
});

test("root failure cannot return a complete discovery", async () => {
  const error = Object.assign(new Error("private detail"), { status: 503 });
  const result = await discoveryFor(fakeApi({ pages: new Map([["root", error]]) }).api)
    .discover("root");

  assert.equal(result.complete, false);
  assert.deepEqual(result.nodes, []);
  assert.equal(result.failures[0].code, "upstream_failure");
  assert.equal(Object.hasOwn(result.failures[0], "message"), false);
});

test("one failing branch preserves successful sibling branches", async () => {
  const pages = new Map([
    ["root", notionPage("root", "Project")],
    ["a", notionPage("a", "A")],
    ["b", notionPage("b", "B")],
    ["c", notionPage("c", "C")],
  ]);
  const blocks = new Map([
    ["root:first", response([childPage("a"), childPage("b"), childPage("c")])],
    ["b:first", Object.assign(new Error("branch failed"), { status: 503 })],
  ]);
  const result = await discoveryFor(fakeApi({ pages, blocks }).api).discover("root");

  assert.equal(result.complete, false);
  assert.equal(node(result, "a").title, "A");
  assert.equal(node(result, "c").title, "C");
  assert.ok(result.failures.some((failure) => failure.pageId === "b"));
});

test("an inaccessible child leaves other nodes intact and discovery incomplete", async () => {
  const inaccessible = Object.assign(new Error("not shared"), { status: 403 });
  const pages = new Map([
    ["root", notionPage("root", "Project")],
    ["a", notionPage("a", "A")],
    ["b", inaccessible],
    ["c", notionPage("c", "C")],
  ]);
  const blocks = new Map([
    ["root:first", response([childPage("a"), childPage("b"), childPage("c")])],
  ]);
  const result = await discoveryFor(fakeApi({ pages, blocks }).api).discover("root");

  assert.equal(result.complete, false);
  assert.deepEqual(result.nodes.map((entry) => entry.pageId), ["a", "c", "root"]);
  assert.ok(result.failures.some((failure) =>
    failure.pageId === "b" && failure.code === "inaccessible"));
});

test("cancellation is returned as an explicit incomplete result and stops new branches", async () => {
  const controller = new AbortController();
  const pages = new Map([
    ["root", notionPage("root", "Project")],
    ["child", notionPage("child", "Child")],
  ]);
  const fake = fakeApi({
    pages,
    onList(request) {
      if (request.blockId === "root") {
        controller.abort();
        return response([childPage("child")]);
      }
      return response([]);
    },
  });
  const result = await discoveryFor(fake.api).discover("root", { signal: controller.signal });

  assert.equal(result.complete, false);
  assert.ok(result.failures.some((failure) => failure.code === "canceled"));
  assert.deepEqual(fake.calls.retrieve.map((call) => call.pageId), ["root"]);
});

test("preserves page IDs exactly", async () => {
  const pages = new Map([
    ["Root-ID_Exact", notionPage("Root-ID_Exact", "Root")],
    ["Child-ID_Exact", notionPage("Child-ID_Exact", "Child")],
  ]);
  const blocks = new Map([
    ["Root-ID_Exact:first", response([childPage("Child-ID_Exact")])],
  ]);
  const result = await discoveryFor(fakeApi({ pages, blocks }).api).discover("Root-ID_Exact");

  assert.equal(result.rootPageId, "Root-ID_Exact");
  assert.equal(node(result, "Child-ID_Exact").pageId, "Child-ID_Exact");
});

test("extracts current page titles from all title spans", async () => {
  const pages = new Map([
    ["root", notionPage("root", ["Doc", "Nest", " 😀"])],
  ]);
  const result = await discoveryFor(fakeApi({ pages }).api).discover("root");

  assert.equal(result.complete, true);
  assert.equal(result.nodes[0].title, "DocNest 😀");
});

test("malformed required title metadata makes discovery incomplete", async () => {
  const malformedPage = { object: "page", id: "root", properties: {} };
  const result = await discoveryFor(fakeApi({ pages: new Map([["root", malformedPage]]) }).api)
    .discover("root");

  assert.equal(result.complete, false);
  assert.deepEqual(result.nodes, []);
  assert.equal(result.failures[0].code, "malformed_response");
});

test("linked page references are not treated as hierarchy children", async () => {
  const pages = new Map([["root", notionPage("root", "Project")]]);
  const blocks = new Map([
    ["root:first", response([linkToPage("link-block", "referenced-page")])],
  ]);
  const fake = fakeApi({ pages, blocks });
  const result = await discoveryFor(fake.api).discover("root");

  assert.equal(result.complete, true);
  assert.deepEqual(result.nodes.map((entry) => entry.pageId), ["root"]);
  assert.deepEqual(fake.calls.retrieve.map((call) => call.pageId), ["root"]);
});

test("databases are neither traversed nor treated as page hierarchy", async () => {
  const pages = new Map([["root", notionPage("root", "Project")]]);
  const blocks = new Map([
    ["root:first", response([childDatabase("database-id")])],
    ["database-id:first", response([childPage("database-row")])],
  ]);
  const fake = fakeApi({ pages, blocks });
  const result = await discoveryFor(fake.api).discover("root");

  assert.equal(result.complete, true);
  assert.deepEqual(result.nodes.map((entry) => entry.pageId), ["root"]);
  assert.equal(fake.calls.list.some((call) => call.blockId === "database-id"), false);
});

test("duplicate child-page relationships fail safely without duplicate nodes", async () => {
  const pages = new Map([
    ["root", notionPage("root", "Project")],
    ["child", notionPage("child", "Child")],
  ]);
  const blocks = new Map([
    ["root:first", response([childPage("child"), childPage("child")])],
  ]);
  const result = await discoveryFor(fakeApi({ pages, blocks }).api).discover("root");

  assert.equal(result.complete, false);
  assert.equal(result.nodes.filter((entry) => entry.pageId === "child").length, 1);
  assert.ok(result.failures.some((failure) => failure.code === "duplicate_relationship"));
});

test("cycle relationships are rejected without looping", async () => {
  const pages = new Map([
    ["root", notionPage("root", "Project")],
    ["child", notionPage("child", "Child")],
  ]);
  const blocks = new Map([
    ["root:first", response([childPage("child")])],
    ["child:first", response([childPage("root")])],
  ]);
  const fake = fakeApi({ pages, blocks });
  const result = await discoveryFor(fake.api).discover("root");

  assert.equal(result.complete, false);
  assert.ok(result.failures.some((failure) => failure.code === "invalid_hierarchy"));
  assert.deepEqual(fake.calls.retrieve.map((call) => call.pageId), ["root", "child"]);
});

test("complete discovery directly passes Capability 06 hierarchy validation", async () => {
  const pages = new Map([
    ["root", notionPage("root", "Project")],
    ["child", notionPage("child", "Child")],
  ]);
  const blocks = new Map([["root:first", response([childPage("child")])]]);
  const result = await discoveryFor(fakeApi({ pages, blocks }).api).discover("root");
  const hierarchy = createProjectHierarchy({ pages: result.nodes });

  assert.equal(result.complete, true);
  assert.equal(hierarchy.rootPageId, "root");
});

test("complete discovery produces a deterministic Capability 06 path plan", async () => {
  const pages = new Map([
    ["root", notionPage("root", "Project")],
    ["a", notionPage("a", "Design")],
    ["z", notionPage("z", "Design")],
  ]);
  const blocks = new Map([
    ["root:first", response([childPage("z"), childPage("a")])],
  ]);
  const result = await discoveryFor(fakeApi({ pages, blocks }).api).discover("root");
  const first = planHierarchyPaths(result);
  const second = planHierarchyPaths(result);

  assert.deepEqual(first, second);
  assert.equal(first.pageTargets.root, "index.md");
  assert.equal(first.pageTargets.a, "Design/index.md");
  assert.match(first.pageTargets.z, /^Design--.+\/index\.md$/);
});

test("incomplete discovery cannot be consumed as authoritative path/removal evidence", async () => {
  const unavailable = Object.assign(new Error("offline"), { code: "EAI_AGAIN" });
  const pages = new Map([
    ["root", notionPage("root", "Project")],
    ["child", unavailable],
  ]);
  const blocks = new Map([["root:first", response([childPage("child")])]]);
  const result = await discoveryFor(fakeApi({ pages, blocks }).api).discover("root");

  assert.equal(result.complete, false);
  assert.throws(() => planHierarchyPaths(result), /incomplete hierarchy discovery/);
  assert.equal(Object.hasOwn(result, "deletedPageIds"), false);
  assert.equal(Object.hasOwn(result, "removals"), false);
});

test("discovery performs no filesystem writes or Notion mutations", async () => {
  const originalWrite = nodeFs.writeFileSync;
  let filesystemWrite = false;
  let mutationCalls = 0;
  const failWrite = () => {
    filesystemWrite = true;
    throw new Error("filesystem write attempted");
  };
  const mutation = () => {
    mutationCalls += 1;
    throw new Error("Notion mutation attempted");
  };
  const client = {
    pages: {
      retrieve: async ({ page_id: pageId }) => notionPage(pageId, "Project"),
      create: mutation,
      update: mutation,
    },
    blocks: {
      children: {
        list: async () => response([]),
        append: mutation,
      },
      update: mutation,
      delete: mutation,
    },
  };

  nodeFs.writeFileSync = failWrite;
  try {
    const result = await discoveryFor(createNotionApiAdapter(client)).discover("root");
    assert.equal(result.complete, true);
  } finally {
    nodeFs.writeFileSync = originalWrite;
  }
  assert.equal(filesystemWrite, false);
  assert.equal(mutationCalls, 0);
});
