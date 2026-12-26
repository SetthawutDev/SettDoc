/*
 * Purpose: Retrieves complete, normalized Notion page content while preserving pagination, failure, and cancellation evidence.
 * Used by:
 *   - apps/desktop/main/src/add-project-ipc.cjs
 *   - apps/desktop/main/src/sync-runtime.cjs
 *   - packages/sync-core/src/notion-hierarchy-discovery.cjs
 *   - tests/engine/asset-planning-retrieval.test.cjs
 *   - tests/engine/incremental-child-pages.test.cjs
 *   - tests/engine/notion-hierarchy-discovery.test.cjs
 *   - tests/engine/notion-reader.test.cjs
 *   - tests/engine/performance-optimization.test.cjs
 *   - tests/engine/sync-diagnostics.test.cjs
 *   - tests/integration/desktop-add-project.test.cjs
 *   - tests/integration/desktop-notion-rate-limit.test.cjs
 *   - tests/integration/rel03-recovery.test.cjs
 */
const { AsyncLocalStorage } = require("node:async_hooks");
const { createNormalizedPage } = require("./normalized-page.cjs");
const { apiFailureEvidence } = require("./api-failure-evidence.cjs");

const RETRYABLE_CODES = new Set([
  "rate_limited",
  "conflict_error",
  "internal_server_error",
  "service_overload",
  "service_unavailable",
  "gateway_timeout",
  "request_timeout",
  "response_error",
  "ECONNRESET",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
]);
const INACCESSIBLE_CODES = new Set([
  "object_not_found",
  "restricted_resource",
]);
const NETWORK_CODES = new Set(["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EAI_AGAIN", "ENOTFOUND",
  "ENETUNREACH", "EHOSTUNREACH", "ENETDOWN", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET"]);
const PAGE_BOUNDARY_BLOCKS = new Set(["child_page", "child_database"]);

class NotionReaderError extends Error {
  constructor(code, message, options = {}) {
    super(message);
    this.name = "NotionReaderError";
    this.code = code;
    this.retryable = options.retryable === true;
    this.incomplete = options.incomplete === true;
    this.stage = options.stage || null;
    Object.assign(this, apiFailureEvidence(options));
  }
}

// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function requireObject(value, name) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new NotionReaderError(
      "malformed_response",
      `${name} must be an object.`,
      { stage: "normalization" },
    );
  }
  return value;
}

// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function requireNonEmptyString(value, name) {
  if (typeof value !== "string" || value.length === 0) {
    throw new NotionReaderError(
      "malformed_response",
      `${name} must be a non-empty string.`,
      { stage: "normalization" },
    );
  }
  return value;
}

function canceledError(stage) {
  return new NotionReaderError("canceled", "Notion page reading was canceled.", {
    incomplete: true,
    stage,
  });
}

function assertNotCanceled(signal, stage) {
  if (signal?.aborted) throw canceledError(stage);
}

function classifyUpstreamError(error, stage) {
  if (error instanceof NotionReaderError) return error;
  if (error instanceof SyntaxError) {
    return new NotionReaderError("malformed_response", "Notion returned malformed data.", {
      stage,
    });
  }
  const status = Number.isInteger(error?.status) ? error.status : null;
  const code = typeof error?.code === "string" ? error.code : null;
  const evidence = apiFailureEvidence(error);
  if (status === 401 || code === "unauthorized") {
    return new NotionReaderError("authentication_required", "The Notion connection needs authentication.", { stage, ...evidence });
  }
  if (status === 429 || status === 529 || code === "rate_limited") {
    return new NotionReaderError("rate_limited", "Notion rate limited the request.", {
      retryable: !(error instanceof TypeError) && error.retryHandled !== true,
      ...evidence,
      stage,
    });
  }
  if ([403, 404].includes(status) || INACCESSIBLE_CODES.has(code)) {
    return new NotionReaderError("inaccessible", "The requested Notion content is inaccessible.", {
      ...evidence,
      stage,
    });
  }
  // Preserve existing retry eligibility, including TypeErrors previously treated as malformed.
  const retryable = !(error instanceof TypeError) && ((status !== null && status >= 500)
    || RETRYABLE_CODES.has(code)
    || RETRYABLE_CODES.has(error?.cause?.code));
  if (NETWORK_CODES.has(code) || NETWORK_CODES.has(error?.cause?.code)) {
    return new NotionReaderError("network_failure", "The Notion connection was interrupted.", {
      ...evidence,
      retryable: retryable && error?.retryHandled !== true, stage,
    });
  }
  return new NotionReaderError("upstream_failure", "A Notion read request failed.", {
    ...evidence,
    retryable: retryable && error?.retryHandled !== true,
    stage,
  });
}

function asIncomplete(error, stage) {
  const classified = classifyUpstreamError(error, stage);
  return new NotionReaderError(classified.code, classified.message, {
    ...apiFailureEvidence(classified),
    retryable: classified.retryable,
    incomplete: true,
    stage,
  });
}

function retryAfterMs(error) {
  const raw = error?.headers?.get?.("retry-after")
    ?? error?.headers?.["retry-after"]
    ?? error?.body?.retry_after;
  const seconds = Number(raw);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : null;
}

function defaultSleep(milliseconds, signal) {
  assertNotCanceled(signal, "retry_wait");
  if (milliseconds <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener?.("abort", onAbort);
      resolve();
    }, milliseconds);
    function onAbort() {
      clearTimeout(timer);
      reject(canceledError("retry_wait"));
    }
    signal?.addEventListener?.("abort", onAbort, { once: true });
  });
}

function safeHttpUrl(value) {
  if (typeof value !== "string") return null;
  try {
    const parsed = new URL(value);
    return new Set(["http:", "https:"]).has(parsed.protocol) ? parsed.href : null;
  } catch {
    return null;
  }
}

function normalizeRichText(value, name) {
  if (!Array.isArray(value)) {
    throw new NotionReaderError("malformed_response", `${name} must be an array.`, {
      stage: "normalization",
    });
  }
  return value.map((input, index) => {
    const item = requireObject(input, `${name}[${index}]`);
    let text;
    if (typeof item.plain_text === "string") text = item.plain_text;
    else if (item.type === "text" && typeof item.text?.content === "string") text = item.text.content;
    else if (item.type === "equation" && typeof item.equation?.expression === "string") {
      text = item.equation.expression;
    } else {
      throw new NotionReaderError(
        "malformed_response",
        `${name}[${index}] does not contain textual content.`,
        { stage: "normalization" },
      );
    }

    const annotations = item.annotations === undefined
      ? {}
      : requireObject(item.annotations, `${name}[${index}].annotations`);
    for (const field of ["bold", "italic", "strikethrough", "code"]) {
      if (annotations[field] !== undefined && typeof annotations[field] !== "boolean") {
        throw new NotionReaderError(
          "malformed_response",
          `${name}[${index}].annotations.${field} must be a boolean.`,
          { stage: "normalization" },
        );
      }
    }

    const href = safeHttpUrl(item.href ?? item.text?.link?.url);
    return {
      text,
      ...(annotations.bold ? { bold: true } : {}),
      ...(annotations.italic ? { italic: true } : {}),
      ...(annotations.strikethrough ? { strikethrough: true } : {}),
      ...(annotations.code ? { code: true } : {}),
      ...(href ? { href } : {}),
    };
  });
}

function richTextFor(block, type) {
  const data = requireObject(block[type], `${type} data`);
  return normalizeRichText(data.rich_text, `${type}.rich_text`);
}

function plainText(value, name) {
  return normalizeRichText(value, name).map((item) => item.text).join("");
}

function optionalAssetName(data) {
  if (typeof data.name !== "string" || data.name.length === 0 || /[\r\n]/.test(data.name)) return null;
  return data.name;
}

function normalizeBlock(block, children) {
  const id = requireNonEmptyString(block.id, "block.id");
  const type = requireNonEmptyString(block.type, "block.type");
  const base = { id, type, children };

  switch (type) {
    case "paragraph":
    case "bulleted_list_item":
    case "numbered_list_item":
    case "quote":
    case "toggle":
      return { ...base, richText: richTextFor(block, type) };
    case "heading_1":
    case "heading_2":
    case "heading_3":
      return {
        id,
        type: "heading",
        level: Number(type.slice(-1)),
        richText: richTextFor(block, type),
        children,
      };
    case "to_do": {
      const data = requireObject(block.to_do, "to_do data");
      if (typeof data.checked !== "boolean") {
        throw new NotionReaderError("malformed_response", "to_do.checked must be a boolean.", {
          stage: "normalization",
        });
      }
      return { ...base, checked: data.checked, richText: normalizeRichText(data.rich_text, "to_do.rich_text") };
    }
    case "divider":
      requireObject(block.divider, "divider data");
      return base;
    case "code": {
      const data = requireObject(block.code, "code data");
      if (data.language !== undefined && typeof data.language !== "string") {
        throw new NotionReaderError("malformed_response", "code.language must be a string.", {
          stage: "normalization",
        });
      }
      return {
        ...base,
        code: plainText(data.rich_text, "code.rich_text"),
        language: data.language || "",
      };
    }
    case "callout": {
      const data = requireObject(block.callout, "callout data");
      const emoji = data.icon?.type === "emoji" && typeof data.icon.emoji === "string"
        ? data.icon.emoji
        : undefined;
      return {
        ...base,
        ...(emoji ? { emoji } : {}),
        richText: normalizeRichText(data.rich_text, "callout.rich_text"),
      };
    }
    case "equation": {
      const data = requireObject(block.equation, "equation data");
      return { ...base, expression: requireNonEmptyString(data.expression, "equation.expression") };
    }
    case "bookmark": {
      const data = requireObject(block.bookmark, "bookmark data");
      return {
        ...base,
        url: requireNonEmptyString(data.url, "bookmark.url"),
        caption: data.caption === undefined ? [] : normalizeRichText(data.caption, "bookmark.caption"),
      };
    }
    case "image":
    case "file": {
      const data = requireObject(block[type], `${type} data`);
      const name = optionalAssetName(data);
      return {
        ...base,
        assetReference: { referenceId: id, ...(name ? { name } : {}) },
        caption: data.caption === undefined ? [] : normalizeRichText(data.caption, `${type}.caption`),
      };
    }
    case "child_page": {
      const data = requireObject(block.child_page, "child_page data");
      const label = typeof data.title === "string" && data.title.trim()
        ? data.title.replace(/[\r\n]+/g, " ")
        : "Untitled";
      return { id, type: "page_reference", targetPageId: id, label, children: [] };
    }
    case "link_to_page": {
      const data = requireObject(block.link_to_page, "link_to_page data");
      if (data.type !== "page_id") return base;
      return {
        id,
        type: "page_reference",
        targetPageId: requireNonEmptyString(data.page_id, "link_to_page.page_id"),
        label: "Linked page",
        children: [],
      };
    }
    case "table": {
      const data = requireObject(block.table, "table data");
      if (data.has_column_header !== undefined && typeof data.has_column_header !== "boolean") {
        throw new NotionReaderError(
          "malformed_response",
          "table.has_column_header must be a boolean when provided.",
          { stage: "normalization" },
        );
      }
      return { ...base, hasHeaderRow: data.has_column_header === true };
    }
    case "table_row": {
      const data = requireObject(block.table_row, "table_row data");
      if (!Array.isArray(data.cells)) {
        throw new NotionReaderError("malformed_response", "table_row.cells must be an array.", {
          stage: "normalization",
        });
      }
      return {
        ...base,
        cells: data.cells.map((cell, index) =>
          normalizeRichText(cell, `table_row.cells[${index}]`)),
      };
    }
    default:
      return base;
  }
}

function titleFromPage(page) {
  const properties = page.properties;
  if (!properties || typeof properties !== "object" || Array.isArray(properties)) return "Untitled";
  const titleProperty = Object.values(properties).find((property) => property?.type === "title");
  if (!titleProperty) return "Untitled";
  const title = plainText(titleProperty.title, "page title").trim();
  return title || "Untitled";
}

function createNotionApiAdapter(client) {
  if (typeof client?.pages?.retrieve !== "function"
    || typeof client?.blocks?.children?.list !== "function") {
    throw new TypeError("A read-capable Notion client is required.");
  }
  const adapter = {
    retrievePage({ pageId }) {
      return client.pages.retrieve({ page_id: pageId });
    },
    listBlockChildren({ blockId, startCursor, pageSize }) {
      return client.blocks.children.list({
        block_id: blockId,
        page_size: pageSize,
        ...(startCursor ? { start_cursor: startCursor } : {}),
      });
    },
  };
  if (typeof client.blocks.retrieve === "function") {
    adapter.retrieveBlock = ({ blockId }) => client.blocks.retrieve({ block_id: blockId });
  }
  return Object.freeze(adapter);
}

class NotionReader {
  constructor(options = {}) {
    if (typeof options.api?.retrievePage !== "function"
      || typeof options.api?.listBlockChildren !== "function") {
      throw new TypeError("A read-only Notion API adapter is required.");
    }
    if (!Number.isInteger(options.maxRetries ?? 2) || (options.maxRetries ?? 2) < 0) {
      throw new TypeError("maxRetries must be a non-negative integer.");
    }
    for (const [name, value] of [
      ["retryBaseMs", options.retryBaseMs ?? 250],
      ["maxRetryDelayMs", options.maxRetryDelayMs ?? 30_000],
    ]) {
      if (!Number.isFinite(value) || value < 0) throw new TypeError(`${name} must be non-negative.`);
    }
    if (!Number.isInteger(options.maxPaginationPages ?? 10_000)
      || (options.maxPaginationPages ?? 10_000) <= 0) {
      throw new TypeError("maxPaginationPages must be a positive integer.");
    }
    this.api = options.api;
    this.maxRetries = options.maxRetries ?? 2;
    this.retryBaseMs = options.retryBaseMs ?? 250;
    this.maxRetryDelayMs = options.maxRetryDelayMs ?? 30_000;
    this.maxPaginationPages = options.maxPaginationPages ?? 10_000;
    this.sleep = options.sleep || defaultSleep;
    this.readRuns = new AsyncLocalStorage();
  }

  withRunCache(operation) {
    const run = { pages: new Map(), metadata: new Map(), containers: new Set(), bytes: 0 };
    return this.readRuns.run(run, async () => {
      try { return await operation(); }
      finally {
        for (const containers of run.containers) containers.clear();
        run.containers.clear();
        run.pages.clear();
        run.metadata.clear();
      }
    });
  }

  async captureDiscoveryPage(pageId, metadata, operation) {
    const run = this.readRuns.getStore();
    if (!run || run.pages.size >= 4096 || typeof metadata?.last_edited_time !== "string") return operation();
    const capture = { containers: new Map(), bytes: 0, complete: true };
    let retained = false;
    try {
      const complete = await this.readRuns.run({ ...run, capture }, operation);
      if (complete && capture.complete && run.bytes + capture.bytes <= 32 * 1024 * 1024) {
        run.pages.set(pageId, { revision: metadata.last_edited_time, containers: capture.containers });
        run.containers.add(capture.containers);
        run.bytes += capture.bytes;
        retained = true;
      }
      return complete;
    } finally {
      if (!retained) capture.containers.clear();
    }
  }

  // Cancellation is observed around asynchronous boundaries so a later result cannot silently
  // continue work after the caller stopped waiting.
  async request(operation, signal, stage) {
    for (let attempt = 0; ; attempt += 1) {
      assertNotCanceled(signal, stage);
      try {
        const result = await operation();
        assertNotCanceled(signal, stage);
        return result;
      } catch (error) {
        if (signal?.aborted) throw canceledError(stage);
        const classified = classifyUpstreamError(error, stage);
        if (!classified.retryable || attempt >= this.maxRetries) throw classified;
        const requestedDelay = retryAfterMs(error);
        const fallbackDelay = this.retryBaseMs * (2 ** attempt);
        const delay = requestedDelay ?? Math.min(this.maxRetryDelayMs, fallbackDelay);
        await this.sleep(delay, signal);
      }
    }
  }

  async retrievePage(pageId, signal) {
    const page = await this.request(
      () => this.api.retrievePage({ pageId, signal }),
      signal,
      "page_metadata",
    );
    if (page?.archived === true || page?.in_trash === true) {
      throw new NotionReaderError("inaccessible", "The requested Notion page is archived or trashed.", { stage: "page_metadata" });
    }
    const run = this.readRuns.getStore();
    if (run) {
      run.metadata.clear();
      run.metadata.set(pageId, page);
    }
    return page;
  }

  async *iterateBlockChildren(blockId, signal) {
    const run = this.readRuns.getStore();
    const reused = run?.reuse?.get(blockId);
    if (reused) {
      for (const block of reused) {
        assertNotCanceled(signal, "block_children");
        yield structuredClone(block);
      }
      return;
    }
    const collected = [];
    const capture = run?.capture;
    const seenCursors = new Set();
    let startCursor;
    let pageCount = 0;

    for (;;) {
      pageCount += 1;
      if (pageCount > this.maxPaginationPages) {
        throw new NotionReaderError(
          "malformed_response",
          "Block pagination exceeded its safety limit.",
          { stage: "block_children" },
        );
      }
      const response = await this.request(
        () => this.api.listBlockChildren({
          blockId,
          startCursor,
          pageSize: 100,
          signal,
        }),
        signal,
        "block_children",
      );
      requireObject(response, "block-children response");
      if (!Array.isArray(response.results) || typeof response.has_more !== "boolean") {
        throw new NotionReaderError(
          "malformed_response",
          "Block pagination metadata is malformed.",
          { stage: "block_children" },
        );
      }
      for (const result of response.results) {
        if (capture?.complete) {
          capture.bytes += Buffer.byteLength(JSON.stringify(result), "utf8");
          if (capture.bytes + run.bytes > 32 * 1024 * 1024) {
            capture.complete = false;
            capture.containers.clear();
            collected.length = 0;
          } else collected.push(structuredClone(result));
        }
        yield result;
      }
      if (!response.has_more) {
        if (capture?.complete) capture.containers.set(blockId, collected);
        return;
      }

      const nextCursor = requireNonEmptyString(response.next_cursor, "pagination next_cursor");
      if (nextCursor === startCursor || seenCursors.has(nextCursor)) {
        throw new NotionReaderError(
          "malformed_response",
          "Block pagination repeated a cursor.",
          { stage: "block_children" },
        );
      }
      seenCursors.add(nextCursor);
      startCursor = nextCursor;
    }
  }

  async listAllChildren(blockId, signal) {
    const results = [];
    for await (const block of this.iterateBlockChildren(blockId, signal)) results.push(block);
    return results;
  }

  async readBlock(rawBlock, signal, seenBlockIds, childPageIds) {
    assertNotCanceled(signal, "block_traversal");
    const block = requireObject(rawBlock, "block");
    const id = requireNonEmptyString(block.id, "block.id");
    const type = requireNonEmptyString(block.type, "block.type");
    if (typeof block.has_children !== "boolean") {
      throw new NotionReaderError("malformed_response", "block.has_children must be a boolean.", {
        stage: "block_traversal",
      });
    }
    if (seenBlockIds.has(id)) {
      throw new NotionReaderError("malformed_response", "The block tree contains a repeated block ID.", {
        stage: "block_traversal",
      });
    }
    seenBlockIds.add(id);

    let children = [];
    if (block.has_children && !PAGE_BOUNDARY_BLOCKS.has(type)) {
      assertNotCanceled(signal, "block_traversal");
      const rawChildren = await this.listAllChildren(id, signal);
      for (const child of rawChildren) {
        assertNotCanceled(signal, "block_traversal");
        children.push(await this.readBlock(child, signal, seenBlockIds, childPageIds));
      }
    }
    const normalized = normalizeBlock(block, children);
    if (type === "child_page") childPageIds?.add(id);
    return normalized;
  }

  async readPage(pageId, options = {}) {
    if (typeof pageId !== "string" || pageId.length === 0) {
      throw new TypeError("pageId must be a non-empty string.");
    }
    const signal = options.signal;
    let stage = "page_metadata";

    try {
      assertNotCanceled(signal, stage);
      const run = this.readRuns.getStore();
      // Only metadata just returned by this reader in this run may be supplied
      // by the engine. Standalone/Incremental reads retain their original path.
      const rawPage = run && options.metadata && run.metadata.get(pageId) === options.metadata
        ? options.metadata : await this.retrievePage(pageId, signal);
      const page = requireObject(rawPage, "page response");
      const returnedPageId = requireNonEmptyString(page.id, "page.id");
      const title = titleFromPage(page);
      const saved = run?.pages.get(pageId);
      const reuse = returnedPageId === pageId && typeof page.last_edited_time === "string"
        && saved?.revision === page.last_edited_time ? saved.containers : null;
      run?.metadata.delete(pageId);
      run?.pages.delete(pageId);

      const convert = async () => {
        stage = "block_traversal";
        const rawBlocks = await this.listAllChildren(returnedPageId, signal);
        const seenBlockIds = new Set();
        const childPageIds = new Set();
        const blocks = [];
        for (const rawBlock of rawBlocks) {
          assertNotCanceled(signal, stage);
          blocks.push(await this.readBlock(rawBlock, signal, seenBlockIds, childPageIds));
        }

        stage = "normalization";
        const normalized = createNormalizedPage({ pageId: returnedPageId, title, blocks });
        // Report only actual child_page blocks, after complete retrieval succeeds.
        // link_to_page references deliberately do not participate in discovery.
        for (const childPageId of childPageIds) options.onChildPage?.(childPageId);
        return normalized;
      };
      return run ? await this.readRuns.run({ ...run, capture: null, reuse }, convert) : await convert();
    } catch (error) {
      throw asIncomplete(error, stage);
    }
  }
}

module.exports = {
  NotionReader,
  NotionReaderError,
  createNotionApiAdapter,
};
