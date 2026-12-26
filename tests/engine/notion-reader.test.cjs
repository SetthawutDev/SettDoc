/*
 * Purpose: Checks notion reader behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const nodeFs = require("node:fs");

const {
  NotionReader,
  NotionReaderError,
  createNotionApiAdapter,
} = require("../../packages/sync-core/src/notion-reader.cjs");
const { convertPageToCandidate } = require("../../packages/sync-core/src/markdown-converter.cjs");
const { createPageCandidate } = require("../../packages/sync-core/src/page-candidate.cjs");

function notionText(text, options = {}) {
  return {
    type: "text",
    plain_text: text,
    text: {
      content: text,
      ...(options.link === undefined ? {} : { link: { url: options.link } }),
    },
    href: options.href ?? null,
    annotations: {
      bold: options.bold === true,
      italic: options.italic === true,
      strikethrough: options.strikethrough === true,
      underline: false,
      code: options.code === true,
      color: "default",
    },
  };
}

function notionPage(id = "page-1", title = "Reader Page") {
  return {
    object: "page",
    id,
    properties: {
      Name: { type: "title", title: [notionText(title)] },
    },
  };
}

function notionBlock(id, type, data, hasChildren = false) {
  return {
    object: "block",
    id,
    type,
    has_children: hasChildren,
    [type]: data,
  };
}

function pageOf(results, options = {}) {
  return {
    results,
    has_more: options.hasMore === true,
    next_cursor: options.nextCursor ?? null,
  };
}

function fakeApi(options = {}) {
  const calls = { retrieve: [], list: [] };
  const responses = options.responses || new Map();
  const api = {
    async retrievePage(request) {
      calls.retrieve.push(request);
      if (options.retrieveError) throw options.retrieveError;
      return options.page || notionPage();
    },
    async listBlockChildren(request) {
      calls.list.push(request);
      if (options.onList) return options.onList(request, calls.list.length);
      const key = `${request.blockId}:${request.startCursor || "first"}`;
      const response = responses.get(key);
      if (response instanceof Error) throw response;
      return response || pageOf([]);
    },
  };
  return { api, calls };
}

function readerFor(api, options = {}) {
  return new NotionReader({ api, maxRetries: 0, ...options });
}

test("normalizes basic page metadata into an immutable Normalized Page", async () => {
  const { api } = fakeApi({ page: notionPage("page-ID_Exact", "DocNest 😀") });
  const page = await readerFor(api).readPage("requested-page");

  assert.equal(page.pageId, "page-ID_Exact");
  assert.equal(page.title, "DocNest 😀");
  assert.deepEqual(page.blocks, []);
  assert.equal(Object.isFrozen(page), true);
  assert.equal(Object.isFrozen(page.blocks), true);
});

test("normalizes paragraph rich text, annotations, Unicode, and safe links", async () => {
  const paragraph = notionBlock("paragraph-ID_Exact", "paragraph", {
    rich_text: [
      notionText("Hello 😀 ", { bold: true }),
      notionText("café", { italic: true, href: "https://example.com/docs" }),
      notionText(" unsafe", { href: "javascript:alert(1)" }),
    ],
  });
  const { api } = fakeApi({ responses: new Map([["page-1:first", pageOf([paragraph])]]) });
  const page = await readerFor(api).readPage("page-1");

  assert.equal(page.blocks[0].id, "paragraph-ID_Exact");
  assert.deepEqual(page.blocks[0].richText, [
    { text: "Hello 😀 ", bold: true },
    { text: "café", italic: true, href: "https://example.com/docs" },
    { text: " unsafe" },
  ]);
});

test("maps every approved non-table block type", async () => {
  const blocks = [
    notionBlock("paragraph", "paragraph", { rich_text: [notionText("Paragraph")] }),
    notionBlock("h1", "heading_1", { rich_text: [notionText("One")] }),
    notionBlock("h2", "heading_2", { rich_text: [notionText("Two")] }),
    notionBlock("h3", "heading_3", { rich_text: [notionText("Three")] }),
    notionBlock("bullet", "bulleted_list_item", { rich_text: [notionText("Bullet")] }),
    notionBlock("number", "numbered_list_item", { rich_text: [notionText("Number")] }),
    notionBlock("todo", "to_do", { rich_text: [notionText("Done")], checked: true }),
    notionBlock("quote", "quote", { rich_text: [notionText("Quote")] }),
    notionBlock("divider", "divider", {}),
    notionBlock("code", "code", { rich_text: [notionText("const x = 1;")], language: "javascript" }),
    notionBlock("callout", "callout", {
      rich_text: [notionText("Note")],
      icon: { type: "emoji", emoji: "📌" },
    }),
    notionBlock("toggle", "toggle", { rich_text: [notionText("Details")] }),
    notionBlock("equation", "equation", { expression: "x^2" }),
    notionBlock("bookmark", "bookmark", {
      url: "https://example.com/bookmark",
      caption: [notionText("Bookmark")],
    }),
    notionBlock("image", "image", {
      type: "file",
      file: { url: "https://signed.example/private-image" },
      caption: [notionText("Diagram")],
    }),
    notionBlock("file", "file", {
      type: "file",
      file: { url: "https://signed.example/private-file" },
      name: "notes.txt",
      caption: [],
    }),
    notionBlock("child-page-ID", "child_page", { title: "Child" }, true),
    notionBlock("link-block", "link_to_page", { type: "page_id", page_id: "linked-page-ID" }),
  ];
  const { api, calls } = fakeApi({ responses: new Map([["page-1:first", pageOf(blocks)]]) });
  const page = await readerFor(api).readPage("page-1");

  assert.deepEqual(page.blocks.map((block) => block.type), [
    "paragraph",
    "heading",
    "heading",
    "heading",
    "bulleted_list_item",
    "numbered_list_item",
    "to_do",
    "quote",
    "divider",
    "code",
    "callout",
    "toggle",
    "equation",
    "bookmark",
    "image",
    "file",
    "page_reference",
    "page_reference",
  ]);
  assert.deepEqual(page.blocks.slice(1, 4).map((block) => block.level), [1, 2, 3]);
  assert.equal(page.blocks[6].checked, true);
  assert.equal(page.blocks[9].code, "const x = 1;");
  assert.equal(page.blocks[10].emoji, "📌");
  assert.equal(page.blocks[12].expression, "x^2");
  assert.equal(calls.list.length, 1, "child pages remain references instead of recursive page reads");
});

test("normalizes table rows in order and preserves header-row metadata", async () => {
  const table = notionBlock("table-ID", "table", {
    table_width: 2,
    has_column_header: true,
    has_row_header: false,
  }, true);
  const rows = [
    notionBlock("row-header", "table_row", {
      cells: [[notionText("Name")], [notionText("Status")]],
    }),
    notionBlock("row-body", "table_row", {
      cells: [[notionText("DocNest")], [notionText("Active")]],
    }),
  ];
  const responses = new Map([
    ["page-1:first", pageOf([table])],
    ["table-ID:first", pageOf(rows)],
  ]);
  const page = await readerFor(fakeApi({ responses }).api).readPage("page-1");

  assert.equal(page.blocks[0].type, "table");
  assert.equal(page.blocks[0].hasHeaderRow, true);
  assert.deepEqual(page.blocks[0].children.map((row) => row.id), ["row-header", "row-body"]);
  assert.deepEqual(page.blocks[0].children[1].cells, [
    [{ text: "DocNest" }],
    [{ text: "Active" }],
  ]);
});

test("retrieves required descendants recursively", async () => {
  const toggle = notionBlock("toggle-parent", "toggle", { rich_text: [notionText("Parent")] }, true);
  const paragraph = notionBlock("paragraph-child", "paragraph", { rich_text: [notionText("Child")] }, true);
  const bullet = notionBlock("bullet-grandchild", "bulleted_list_item", {
    rich_text: [notionText("Grandchild")],
  });
  const responses = new Map([
    ["page-1:first", pageOf([toggle])],
    ["toggle-parent:first", pageOf([paragraph])],
    ["paragraph-child:first", pageOf([bullet])],
  ]);
  const page = await readerFor(fakeApi({ responses }).api).readPage("page-1");

  assert.equal(page.blocks[0].children[0].id, "paragraph-child");
  assert.equal(page.blocks[0].children[0].children[0].id, "bullet-grandchild");
});

test("consumes every pagination page and preserves block order", async () => {
  const first = notionBlock("first-ID", "paragraph", { rich_text: [notionText("First")] });
  const second = notionBlock("second-ID", "paragraph", { rich_text: [notionText("Second")] });
  const responses = new Map([
    ["page-1:first", pageOf([first], { hasMore: true, nextCursor: "cursor-2" })],
    ["page-1:cursor-2", pageOf([second])],
  ]);
  const { api, calls } = fakeApi({ responses });
  const page = await readerFor(api).readPage("page-1");

  assert.deepEqual(page.blocks.map((block) => block.id), ["first-ID", "second-ID"]);
  assert.deepEqual(calls.list.map((call) => call.startCursor), [undefined, "cursor-2"]);
  assert.ok(calls.list.every((call) => call.pageSize === 100));
});

test("asset references use stable block IDs and discard signed URLs", async () => {
  const image = notionBlock("image-stable-ID", "image", {
    type: "file",
    file: { url: "https://signed.example/image?secret=value" },
    caption: [notionText("Image")],
  });
  const file = notionBlock("file-stable-ID", "file", {
    type: "external",
    external: { url: "https://signed.example/file?secret=value" },
    name: "report.pdf",
    caption: [],
  });
  const responses = new Map([["page-1:first", pageOf([image, file])]]);
  const page = await readerFor(fakeApi({ responses }).api).readPage("page-1");

  assert.deepEqual(page.blocks[0].assetReference, { referenceId: "image-stable-ID" });
  assert.deepEqual(page.blocks[1].assetReference, {
    referenceId: "file-stable-ID",
    name: "report.pdf",
  });
  assert.doesNotMatch(JSON.stringify(page), /signed\.example|secret=value/);
});

test("child-page and linked-page references preserve stable page IDs", async () => {
  const blocks = [
    notionBlock("child-page-ID", "child_page", { title: "Child page" }, true),
    notionBlock("link-block-ID", "link_to_page", { type: "page_id", page_id: "target-page-ID" }),
  ];
  const responses = new Map([["page-1:first", pageOf(blocks)]]);
  const childPageIds = [];
  const page = await readerFor(fakeApi({ responses }).api).readPage("page-1", {
    onChildPage: (id) => childPageIds.push(id),
  });

  assert.equal(page.blocks[0].targetPageId, "child-page-ID");
  assert.equal(page.blocks[1].targetPageId, "target-page-ID");
  assert.deepEqual(childPageIds, ["child-page-ID"]);
});

test("unknown well-formed blocks use the deterministic converter fallback", async () => {
  const unknown = notionBlock("future-ID", "future_widget", { private_payload: "not retained" });
  const responses = new Map([["page-1:first", pageOf([unknown])]]);
  const page = await readerFor(fakeApi({ responses }).api).readPage("page-1");
  const candidate = convertPageToCandidate({
    projectId: "project-1",
    targetRelativePath: "future.md",
    page,
  });

  assert.deepEqual(page.blocks[0], { id: "future-ID", type: "future_widget", children: [] });
  assert.match(candidate.markdown, /Unsupported Notion block `future_widget` \(ID: `future-ID`\)/);
  assert.doesNotMatch(JSON.stringify(page), /private_payload|not retained/);
});

test("rejects malformed required response data without returning a partial page", async () => {
  const malformed = { type: "paragraph", has_children: false, paragraph: { rich_text: [] } };
  const responses = new Map([["page-1:first", pageOf([malformed])]]);

  await assert.rejects(
    readerFor(fakeApi({ responses }).api).readPage("page-1"),
    (error) => error instanceof NotionReaderError
      && error.code === "malformed_response"
      && error.incomplete === true,
  );
});

test("a failed descendant retrieval fails the page as incomplete", async () => {
  const parent = notionBlock("parent", "toggle", { rich_text: [notionText("Parent")] }, true);
  const responses = new Map([
    ["page-1:first", pageOf([parent])],
    ["parent:first", Object.assign(new Error("private upstream detail"), { status: 503 })],
  ]);

  await assert.rejects(
    readerFor(fakeApi({ responses }).api).readPage("page-1"),
    (error) => error.code === "upstream_failure"
      && error.retryable === true
      && error.incomplete === true
      && !error.message.includes("private upstream detail"),
  );
});

test("a later pagination failure cannot be reported as complete", async () => {
  const first = notionBlock("first", "paragraph", { rich_text: [notionText("First")] });
  const responses = new Map([
    ["page-1:first", pageOf([first], { hasMore: true, nextCursor: "next" })],
    ["page-1:next", Object.assign(new Error("offline"), { code: "EAI_AGAIN" })],
  ]);

  await assert.rejects(
    readerFor(fakeApi({ responses }).api).readPage("page-1"),
    (error) => error.code === "network_failure" && error.incomplete === true,
  );
});

test("repeated pagination cursors fail safely instead of looping", async () => {
  const block = notionBlock("one", "paragraph", { rich_text: [notionText("One")] });
  const { api, calls } = fakeApi({
    onList(request) {
      if (!request.startCursor) return pageOf([block], { hasMore: true, nextCursor: "repeat" });
      return pageOf([], { hasMore: true, nextCursor: "repeat" });
    },
  });

  await assert.rejects(
    readerFor(api).readPage("page-1"),
    (error) => error.code === "malformed_response" && error.incomplete === true,
  );
  assert.equal(calls.list.length, 2);
});

test("ever-changing broken pagination is bounded by a safety limit", async () => {
  const { api, calls } = fakeApi({
    onList(_request, callNumber) {
      return pageOf([], { hasMore: true, nextCursor: `cursor-${callNumber}` });
    },
  });
  const reader = new NotionReader({ api, maxRetries: 0, maxPaginationPages: 2 });

  await assert.rejects(
    reader.readPage("page-1"),
    (error) => error.code === "malformed_response" && error.incomplete === true,
  );
  assert.equal(calls.list.length, 2);
});

test("cancellation stops new pagination requests and is distinguishable", async () => {
  const controller = new AbortController();
  const { api, calls } = fakeApi({
    onList() {
      controller.abort();
      return pageOf([], { hasMore: true, nextCursor: "never-requested" });
    },
  });

  await assert.rejects(
    readerFor(api).readPage("page-1", { signal: controller.signal }),
    (error) => error.code === "canceled"
      && error.incomplete === true
      && error.retryable === false,
  );
  assert.equal(calls.list.length, 1);
});

test("the reader performs no filesystem writes", async () => {
  const originalWriteFileSync = nodeFs.writeFileSync;
  const originalPromisesWriteFile = nodeFs.promises.writeFile;
  let writeAttempted = false;
  const failWrite = () => {
    writeAttempted = true;
    throw new Error("filesystem write attempted");
  };
  nodeFs.writeFileSync = failWrite;
  nodeFs.promises.writeFile = failWrite;
  try {
    const { api } = fakeApi();
    const page = await readerFor(api).readPage("page-1");
    assert.equal(page.pageId, "page-1");
  } finally {
    nodeFs.writeFileSync = originalWriteFileSync;
    nodeFs.promises.writeFile = originalPromisesWriteFile;
  }
  assert.equal(writeAttempted, false);
});

test("the SDK adapter exposes and invokes only read operations", async () => {
  let mutationCalls = 0;
  const mutation = () => {
    mutationCalls += 1;
    throw new Error("mutation must not be called");
  };
  const client = {
    pages: {
      retrieve: async ({ page_id: pageId }) => notionPage(pageId),
      create: mutation,
      update: mutation,
    },
    blocks: {
      children: {
        list: async () => pageOf([]),
        append: mutation,
      },
      update: mutation,
      delete: mutation,
    },
  };
  const adapter = createNotionApiAdapter(client);
  const page = await readerFor(adapter).readPage("page-1");

  assert.deepEqual(Object.keys(adapter).sort(), ["listBlockChildren", "retrievePage"]);
  assert.equal(page.pageId, "page-1");
  assert.equal(mutationCalls, 0);
});

test("complete reader output passes the converter and source-map validation", async () => {
  const paragraph = notionBlock("unicode-block", "paragraph", {
    rich_text: [notionText("DocNest 😀 café")],
  });
  const responses = new Map([["page-1:first", pageOf([paragraph])]]);
  const page = await readerFor(fakeApi({ responses }).api).readPage("page-1");
  const candidate = convertPageToCandidate({
    projectId: "project-1",
    targetRelativePath: "reader.md",
    page,
  });

  assert.match(candidate.markdown, /DocNest 😀 café/);
  assert.deepEqual(createPageCandidate(candidate), candidate);
  assert.equal(candidate.sourceMap.notionPageId, "page-1");
  assert.equal(candidate.sourceMap.blocks[0].notionBlockId, "unicode-block");
});

test("bounded retry honors Retry-After without adding scheduler infrastructure", async () => {
  let attempts = 0;
  const delays = [];
  const { api } = fakeApi({
    onList() {
      attempts += 1;
      if (attempts === 1) {
        const error = Object.assign(new Error("rate limited"), { status: 429 });
        error.headers = { get: (name) => name === "retry-after" ? "2" : null };
        throw error;
      }
      return pageOf([]);
    },
  });
  const reader = new NotionReader({
    api,
    maxRetries: 1,
    sleep: async (delay) => delays.push(delay),
  });
  const page = await reader.readPage("page-1");

  assert.equal(page.pageId, "page-1");
  assert.equal(attempts, 2);
  assert.deepEqual(delays, [2_000]);
});

test("inaccessible page retrieval is classified without leaking upstream details", async () => {
  const retrieveError = Object.assign(new Error("sensitive upstream response"), { status: 403 });
  const { api } = fakeApi({ retrieveError });

  await assert.rejects(
    readerFor(api).readPage("page-1"),
    (error) => error.code === "inaccessible"
      && error.incomplete === true
      && !error.message.includes("sensitive upstream response"),
  );
});
