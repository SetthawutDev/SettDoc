/*
 * Purpose: Checks asset planning retrieval behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const nodeFs = require("node:fs");
const path = require("node:path");

const { planPageAssets } = require("../../packages/sync-core/src/asset-planner.cjs");
const {
  AssetRetriever,
  AssetRetrievalError,
} = require("../../packages/sync-core/src/asset-retriever.cjs");
const {
  createReferenceResolutionContext,
} = require("../../packages/sync-core/src/reference-context.cjs");
const {
  convertPageToCandidate,
} = require("../../packages/sync-core/src/markdown-converter.cjs");
const {
  createNotionApiAdapter,
} = require("../../packages/sync-core/src/notion-reader.cjs");

function assetBlock(type, id, name, caption = []) {
  return {
    id,
    type,
    assetReference: { referenceId: `reference-${id}`, ...(name === undefined ? {} : { name }) },
    caption,
  };
}

function normalizedPage(blocks) {
  return { pageId: "page-1", title: "Assets", blocks };
}

function plan(blocks, pageRelativeMarkdownPath = "Architecture/index.md") {
  return planPageAssets({ page: normalizedPage(blocks), pageRelativeMarkdownPath });
}

function sourceBlock(entry, url = "https://signed.example/temporary?secret=value") {
  return {
    id: entry.sourceBlockId,
    type: entry.type,
    [entry.type]: {
      type: "file",
      file: { url, expiry_time: "2026-01-01T00:00:00.000Z" },
    },
  };
}

function retrieverFor(entry, options = {}) {
  const calls = { notion: [], download: [] };
  const notionApi = options.notionApi || {
    async retrieveBlock(request) {
      calls.notion.push(request);
      return sourceBlock(entry);
    },
  };
  const download = options.download || {
    async download(request) {
      calls.download.push(request);
      return { bytes: Buffer.from("asset bytes") };
    },
  };
  return {
    calls,
    retriever: new AssetRetriever({
      notionApi,
      download,
      maxRetries: options.maxRetries ?? 0,
      retryBaseMs: options.retryBaseMs,
      sleep: options.sleep,
    }),
  };
}

test("plans a deterministic local path for an image asset", () => {
  const result = plan([assetBlock("image", "image-1", "diagram.png")]);

  assert.deepEqual(result.assets, [{
    referenceId: "reference-image-1",
    sourceBlockId: "image-1",
    type: "image",
    targetRelativePath: "Architecture/assets/diagram.png",
  }]);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.assets[0]), true);
});

test("plans a deterministic local path for a file asset", () => {
  const result = plan([assetBlock("file", "file-1", "specification.pdf")]);

  assert.equal(result.assets[0].targetRelativePath, "Architecture/assets/specification.pdf");
  assert.equal(result.assets[0].type, "file");
});

test("derives the asset directory from the Capability 06 page path", () => {
  const nested = plan(
    [assetBlock("image", "image-1", "diagram.png")],
    "Architecture/Backend/index.md",
  );
  const root = plan([assetBlock("image", "image-1", "diagram.png")], "index.md");

  assert.equal(nested.assetDirectory, "Architecture/Backend/assets");
  assert.equal(nested.assets[0].targetRelativePath, "Architecture/Backend/assets/diagram.png");
  assert.equal(root.assetDirectory, "assets");
});

test("duplicate filenames receive stable identity suffixes before the extension", () => {
  const result = plan([
    assetBlock("image", "z-image", "diagram.png"),
    assetBlock("image", "a-image", "diagram.png"),
  ]);
  const byId = Object.fromEntries(result.assets.map((asset) => [asset.sourceBlockId, asset]));

  assert.equal(byId["a-image"].targetRelativePath, "Architecture/assets/diagram.png");
  assert.match(byId["z-image"].targetRelativePath, /diagram--cezimage\.png$/);
});

test("case-only filename collisions are separated deterministically", () => {
  const result = plan([
    assetBlock("image", "a", "Diagram.PNG"),
    assetBlock("image", "b", "diagram.png"),
  ]);
  const filenames = result.assets.map((asset) => path.posix.basename(asset.targetRelativePath));

  assert.equal(new Set(filenames.map((name) => name.toLowerCase())).size, 2);
  assert.ok(filenames.some((name) => /--ferenceb\.png$/.test(name)));
});

test("unsafe filename characters are sanitized while safe extensions survive", () => {
  const result = plan([assetBlock("image", "unsafe", "../bad:name?.png")]);
  const filename = path.posix.basename(result.assets[0].targetRelativePath);

  assert.equal(filename, "-bad-name-.png");
  assert.doesNotMatch(filename, /[<>:"/\\|?*]/);
});

test("an empty sanitized filename gets a deterministic identity-based fallback", () => {
  const first = plan([assetBlock("image", "empty", "   ")]);
  const second = plan([assetBlock("image", "empty", "   ")]);

  assert.equal(first.assets[0].targetRelativePath, "Architecture/assets/Image--nceempty");
  assert.deepEqual(first, second);
});

test("long filenames remain bounded and preserve a safe extension", () => {
  const result = plan([assetBlock("file", "long", `${"a".repeat(300)}.pdf`)]);
  const filename = path.posix.basename(result.assets[0].targetRelativePath);

  assert.ok(Buffer.byteLength(filename, "utf8") <= 180);
  assert.match(filename, /\.pdf$/);
});

test("planning is deterministic regardless of normalized block order", () => {
  const firstBlock = assetBlock("image", "a", "same.png");
  const secondBlock = assetBlock("file", "b", "same.png");

  assert.deepEqual(plan([firstBlock, secondBlock]), plan([secondBlock, firstBlock]));
});

test("assetTargets are accepted directly by Capability 05 Reference Context", () => {
  const assetPlan = plan([assetBlock("image", "image-1", "diagram.png")]);
  const context = createReferenceResolutionContext({ assetTargets: assetPlan.assetTargets });

  assert.equal(
    context.assetTargets["reference-image-1"],
    "Architecture/assets/diagram.png",
  );
});

test("final Markdown renders the planned local asset path before hashing", () => {
  const page = normalizedPage([assetBlock("image", "image-1", "diagram.png", [{ text: "Diagram" }])]);
  const assetPlan = planPageAssets({ page, pageRelativeMarkdownPath: "Architecture/index.md" });
  const candidate = convertPageToCandidate({
    projectId: "project-1",
    targetRelativePath: "Architecture/index.md",
    page,
    referenceContext: { assetTargets: assetPlan.assetTargets },
  });

  assert.match(candidate.markdown, /!\[Diagram\]\(assets\/diagram\.png\)/);
  assert.equal(candidate.generatedHash, createHash("sha256").update(candidate.markdown).digest("hex"));
});

test("a fresh Notion source is requested only when retrieval actually begins", async () => {
  const entry = plan([assetBlock("image", "image-1", "diagram.png")]).assets[0];
  const fixture = retrieverFor(entry);

  assert.equal(fixture.calls.notion.length, 0);
  assert.equal(fixture.calls.download.length, 0);
  await fixture.retriever.retrieve(entry);
  assert.equal(fixture.calls.notion.length, 1);
  assert.equal(fixture.calls.download.length, 1);
});

test("the Notion adapter exposes block retrieval only as a read operation", async () => {
  let mutations = 0;
  const mutate = () => { mutations += 1; };
  const client = {
    pages: { retrieve: async () => ({}), update: mutate, create: mutate },
    blocks: {
      retrieve: async ({ block_id: blockId }) => ({ id: blockId }),
      children: { list: async () => ({ results: [], has_more: false }), append: mutate },
      update: mutate,
      delete: mutate,
    },
  };
  const adapter = createNotionApiAdapter(client);

  assert.deepEqual(
    Object.keys(adapter).sort(),
    ["listBlockChildren", "retrieveBlock", "retrievePage"],
  );
  assert.deepEqual(await adapter.retrieveBlock({ blockId: "block-1" }), { id: "block-1" });
  assert.equal(mutations, 0);
});

test("successful retrieval returns immutable copied bytes and the correct SHA-256 hash", async () => {
  const entry = plan([assetBlock("file", "file-1", "report.pdf")]).assets[0];
  const fixture = retrieverFor(entry);
  const candidate = await fixture.retriever.retrieve(entry);
  const expected = createHash("sha256").update("asset bytes").digest("hex");

  assert.equal(candidate.contentHash, expected);
  assert.deepEqual(candidate.bytes, Buffer.from("asset bytes"));
  candidate.bytes[0] = 0;
  assert.deepEqual(candidate.bytes, Buffer.from("asset bytes"));
  assert.equal(Object.isFrozen(candidate), true);
});

test("signed source URLs are absent from Asset Candidates and persistent models", async () => {
  const entry = plan([assetBlock("image", "image-1", "diagram.png")]).assets[0];
  const fixture = retrieverFor(entry);
  const candidate = await fixture.retriever.retrieve(entry);
  const persistedModels = JSON.stringify({ entry, candidate });

  assert.doesNotMatch(persistedModels, /signed\.example|secret=value|https?:/);
  assert.equal(Object.hasOwn(candidate, "url"), false);
});

test("signed URLs and private bytes are not logged", async () => {
  const entry = plan([assetBlock("image", "image-1", "diagram.png")]).assets[0];
  const originalLog = console.log;
  const originalError = console.error;
  const output = [];
  console.log = (...values) => output.push(values.join(" "));
  console.error = (...values) => output.push(values.join(" "));
  try {
    await retrieverFor(entry).retriever.retrieve(entry);
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
  assert.deepEqual(output, []);
});

test("retrieval failures produce no candidate and expose only safe classification", async () => {
  const entry = plan([assetBlock("file", "file-1", "report.pdf")]).assets[0];
  const fixture = retrieverFor(entry, {
    notionApi: { retrieveBlock: async () => { throw Object.assign(new Error("private"), { status: 403 }); } },
  });

  await assert.rejects(
    fixture.retriever.retrieve(entry),
    (error) => error instanceof AssetRetrievalError
      && error.code === "inaccessible"
      && !error.message.includes("private"),
  );
});

test("empty or malformed download responses fail without producing a candidate", async () => {
  const entry = plan([assetBlock("file", "file-1", "report.pdf")]).assets[0];
  for (const response of [{ bytes: Buffer.alloc(0) }, {}, null]) {
    const fixture = retrieverFor(entry, { download: { download: async () => response } });
    await assert.rejects(
      fixture.retriever.retrieve(entry),
      (error) => error instanceof AssetRetrievalError && error.code === "invalid_response",
    );
  }
});

test("cancellation prevents source retrieval and cannot return a candidate", async () => {
  const entry = plan([assetBlock("image", "image-1", "diagram.png")]).assets[0];
  const controller = new AbortController();
  const fixture = retrieverFor(entry);
  controller.abort();

  await assert.rejects(
    fixture.retriever.retrieve(entry, { signal: controller.signal }),
    (error) => error instanceof AssetRetrievalError && error.code === "canceled",
  );
  assert.equal(fixture.calls.notion.length, 0);
  assert.equal(fixture.calls.download.length, 0);
});

test("bounded retry reacquires a fresh URL and uses deterministic fake timing", async () => {
  const entry = plan([assetBlock("image", "image-1", "diagram.png")]).assets[0];
  let notionAttempts = 0;
  let downloadAttempts = 0;
  const delays = [];
  const fixture = retrieverFor(entry, {
    maxRetries: 2,
    retryBaseMs: 10,
    sleep: async (milliseconds) => { delays.push(milliseconds); },
    notionApi: {
      async retrieveBlock() {
        notionAttempts += 1;
        return sourceBlock(entry, `https://signed.example/fresh-${notionAttempts}`);
      },
    },
    download: {
      async download() {
        downloadAttempts += 1;
        if (downloadAttempts < 3) throw Object.assign(new Error("temporary"), { status: 503 });
        return { bytes: Buffer.from("recovered") };
      },
    },
  });

  const candidate = await fixture.retriever.retrieve(entry);
  assert.deepEqual(delays, [10, 20]);
  assert.equal(notionAttempts, 3);
  assert.equal(downloadAttempts, 3);
  assert.deepEqual(candidate.bytes, Buffer.from("recovered"));
});

test("planning and retrieval perform no filesystem writes or global fetches", async () => {
  const originalWrite = nodeFs.writeFileSync;
  const originalFetch = globalThis.fetch;
  let boundaryTouched = false;
  const fail = () => {
    boundaryTouched = true;
    throw new Error("unexpected external boundary");
  };
  nodeFs.writeFileSync = fail;
  globalThis.fetch = fail;
  try {
    const entry = plan([assetBlock("image", "image-1", "diagram.png")]).assets[0];
    await retrieverFor(entry).retriever.retrieve(entry);
  } finally {
    nodeFs.writeFileSync = originalWrite;
    globalThis.fetch = originalFetch;
  }
  assert.equal(boundaryTouched, false);
});

test("asset retrieval never invokes Notion mutation operations", async () => {
  const entry = plan([assetBlock("image", "image-1", "diagram.png")]).assets[0];
  let mutations = 0;
  const mutate = () => { mutations += 1; throw new Error("mutation attempted"); };
  const client = {
    pages: { retrieve: async () => ({}), update: mutate, create: mutate },
    blocks: {
      retrieve: async () => sourceBlock(entry),
      children: { list: async () => ({ results: [], has_more: false }), append: mutate },
      update: mutate,
      delete: mutate,
    },
  };
  const notionApi = createNotionApiAdapter(client);
  const retriever = new AssetRetriever({
    notionApi,
    download: { download: async () => ({ bytes: Buffer.from("asset") }) },
    maxRetries: 0,
  });

  await retriever.retrieve(entry);
  assert.equal(mutations, 0);
});
