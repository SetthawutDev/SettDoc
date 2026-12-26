/*
 * Purpose: Checks reference resolution behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const nodeFs = require("node:fs");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const { convertPageToCandidate } = require("../../packages/sync-core/src/markdown-converter.cjs");
const {
  createReferenceResolutionContext,
} = require("../../packages/sync-core/src/reference-context.cjs");
const { createPageCandidate } = require("../../packages/sync-core/src/page-candidate.cjs");
const {
  createLegacyUnsafeSinglePageCommitterForTests,
} = require("../../packages/storage/src/safe-page-commit.cjs");

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function richText(text, options = {}) {
  return [{ text, ...options }];
}

function normalizedPage(blocks, title = "References") {
  return { pageId: "source-page", title, blocks };
}

function pageReference(options = {}) {
  return {
    id: options.id || "page-reference-block",
    type: "page_reference",
    targetPageId: options.targetPageId || "architecture-page",
    label: options.label || "Architecture",
  };
}

function imageReference(options = {}) {
  return {
    id: options.id || "image-block",
    type: "image",
    assetReference: {
      referenceId: options.referenceId || "image-reference",
      ...(options.name ? { name: options.name } : {}),
    },
    caption: options.caption || richText("Diagram"),
  };
}

function fileReference(options = {}) {
  return {
    id: options.id || "file-block",
    type: "file",
    assetReference: {
      referenceId: options.referenceId || "file-reference",
      ...(options.name ? { name: options.name } : {}),
    },
    caption: options.caption || [],
  };
}

function convert(blocks, options = {}) {
  return convertPageToCandidate({
    projectId: "project-1",
    targetRelativePath: options.targetRelativePath || "Docs/index.md",
    page: normalizedPage(blocks, options.title),
    referenceContext: options.referenceContext,
  });
}

function segmentFor(candidate, blockId) {
  const mapping = candidate.sourceMap.blocks.find((entry) => entry.notionBlockId === blockId);
  assert.ok(mapping, `missing source mapping for ${blockId}`);
  return {
    mapping,
    segment: candidate.markdown.slice(mapping.startOffset, mapping.endOffset),
  };
}

test("resolved page references render normal relative Markdown links", () => {
  const candidate = convert([pageReference()], {
    referenceContext: {
      pageTargets: { "architecture-page": "Architecture/index.md" },
    },
  });

  assert.equal(candidate.markdown, "# References\n\n[Architecture](../Architecture/index.md)\n");
});

test("unresolved page references preserve the escaped visible label as plain text", () => {
  const candidate = convert([pageReference({ label: "Architecture [Draft]" })]);

  assert.equal(candidate.markdown, "# References\n\nArchitecture \\[Draft\\]\n");
  assert.doesNotMatch(candidate.markdown, /docnest-page:|\.md\)/);
});

test("resolved images render local relative paths with safe Markdown encoding", () => {
  const candidate = convert([imageReference()], {
    targetRelativePath: "Docs/Guide/index.md",
    referenceContext: {
      assetTargets: { "image-reference": "assets/diagram (1).png" },
    },
  });

  assert.equal(
    candidate.markdown,
    "# References\n\n![Diagram](../../assets/diagram%20%281%29.png)\n",
  );
});

test("resolved files render normal local Markdown links", () => {
  const candidate = convert([fileReference({ name: "report.pdf" })], {
    referenceContext: {
      assetTargets: { "file-reference": "assets/report.pdf" },
    },
  });

  assert.equal(candidate.markdown, "# References\n\n[report.pdf](../assets/report.pdf)\n");
});

test("unresolved assets render deterministic non-link text fallbacks", () => {
  const candidate = convert([
    imageReference({ caption: richText("Diagram *draft*") }),
    fileReference({ name: "notes[1].txt" }),
    imageReference({ id: "missing-image", referenceId: "missing-image-ref", caption: [] }),
    fileReference({ id: "missing-file", referenceId: "missing-file-ref" }),
  ]);

  assert.equal(candidate.markdown, [
    "# References",
    "",
    "Diagram \\*draft\\*",
    "",
    "notes\\[1\\].txt",
    "",
    "Image unavailable",
    "",
    "File unavailable",
    "",
  ].join("\n"));
  assert.doesNotMatch(candidate.markdown, /docnest-asset:|https?:\/\//);
});

test("reference context is immutable and detached from caller-owned mappings", () => {
  const input = {
    pageTargets: { "page-1": "Pages/one.md" },
    assetTargets: { "asset-1": "assets/one.png" },
  };
  const context = createReferenceResolutionContext(input);
  input.pageTargets["page-1"] = "Pages/changed.md";
  context.pageTargets["page-1"] = "Pages/mutated.md";

  assert.equal(context.pageTargets["page-1"], "Pages/one.md");
  assert.equal(context.assetTargets["asset-1"], "assets/one.png");
  assert.equal(Object.isFrozen(context), true);
  assert.equal(Object.isFrozen(context.pageTargets), true);
  assert.equal(Object.isFrozen(context.assetTargets), true);
});

test("absolute reference targets are rejected", () => {
  assert.throws(
    () => createReferenceResolutionContext({ pageTargets: { page: "/private/page.md" } }),
    /safe relative mirror path/,
  );
  assert.throws(
    () => createReferenceResolutionContext({ assetTargets: { asset: "C:\\private\\asset.png" } }),
    /safe relative mirror path/,
  );
});

test("traversal and malformed reference targets are rejected", () => {
  for (const target of ["../outside.md", "assets/../../outside.png", "assets//image.png", "./page.md"]) {
    assert.throws(
      () => createReferenceResolutionContext({ assetTargets: { asset: target } }),
      /traversal or malformed segments/,
    );
  }
  assert.throws(
    () => createReferenceResolutionContext({ pageTargets: { page: "https://example.com/page.md" } }),
    /safe relative mirror path/,
  );
});

test("final candidate contains resolved paths before its hash is calculated", () => {
  const candidate = convert([pageReference(), imageReference()], {
    referenceContext: {
      pageTargets: { "architecture-page": "Architecture/index.md" },
      assetTargets: { "image-reference": "assets/diagram.png" },
    },
  });

  assert.match(candidate.markdown, /\[Architecture\]\(\.\.\/Architecture\/index\.md\)/);
  assert.match(candidate.markdown, /!\[Diagram\]\(\.\.\/assets\/diagram\.png\)/);
  assert.doesNotMatch(candidate.markdown, /docnest-(page|asset):/);
  assert.equal(candidate.generatedHash, sha256(candidate.markdown));
  assert.equal(candidate.sourceMap.markdownHash, candidate.generatedHash);
});

test("source-map ranges and hashes describe final linked substrings", () => {
  const candidate = convert([pageReference(), imageReference()], {
    referenceContext: {
      pageTargets: { "architecture-page": "Architecture/index.md" },
      assetTargets: { "image-reference": "assets/diagram.png" },
    },
  });
  const pageSegment = segmentFor(candidate, "page-reference-block");
  const imageSegment = segmentFor(candidate, "image-block");

  assert.equal(pageSegment.segment, "[Architecture](../Architecture/index.md)");
  assert.equal(imageSegment.segment, "![Diagram](../assets/diagram.png)");
  assert.equal(pageSegment.mapping.generatedHash, sha256(pageSegment.segment));
  assert.equal(imageSegment.mapping.generatedHash, sha256(imageSegment.segment));
});

test("changing a resolved target changes the final candidate hash deterministically", () => {
  const firstContext = { pageTargets: { "architecture-page": "Architecture/index.md" } };
  const secondContext = { pageTargets: { "architecture-page": "Design/index.md" } };

  const first = convert([pageReference()], { referenceContext: firstContext });
  const repeated = convert([pageReference()], { referenceContext: firstContext });
  const second = convert([pageReference()], { referenceContext: secondContext });

  assert.deepEqual(first, repeated);
  assert.notEqual(first.markdown, second.markdown);
  assert.notEqual(first.generatedHash, second.generatedHash);
});

test("candidate validation requires no post-candidate reference replacement", () => {
  const candidate = convert([pageReference()], {
    referenceContext: {
      pageTargets: { "architecture-page": "Architecture/index.md" },
    },
  });

  assert.deepEqual(createPageCandidate(candidate), candidate);
  assert.equal(Object.isFrozen(candidate), true);
  assert.doesNotMatch(JSON.stringify(candidate), /docnest-page:|docnest-asset:/);
});

test("Unicode labels retain exact JavaScript UTF-16 source-map offsets", () => {
  const candidate = convert([pageReference({ label: "Architecture 😀 café" })], {
    referenceContext: {
      pageTargets: { "architecture-page": "Architecture/index.md" },
    },
  });
  const { mapping, segment } = segmentFor(candidate, "page-reference-block");

  assert.equal(segment, "[Architecture 😀 café](../Architecture/index.md)");
  assert.equal(mapping.endOffset - mapping.startOffset, segment.length);
  assert.notEqual(segment.length, Array.from(segment).length);
  assert.equal(candidate.sourceMap.offsetEncoding, "utf16_code_units");
});

test("ordinary block rendering is unchanged by unrelated resolution data", () => {
  const blocks = [
    { id: "paragraph", type: "paragraph", richText: richText("Ordinary text") },
    { id: "divider", type: "divider" },
  ];
  const withoutContext = convert(blocks);
  const withUnusedContext = convert(blocks, {
    referenceContext: {
      pageTargets: { unused: "Pages/unused.md" },
      assetTargets: { unused: "assets/unused.png" },
    },
  });

  assert.deepEqual(withUnusedContext, withoutContext);
  assert.equal(withoutContext.markdown, "# References\n\nOrdinary text\n\n---\n");
});

test("the final resolved candidate is accepted by Safe Page Commit", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-reference-commit-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const candidate = convert([pageReference()], {
    targetRelativePath: "Docs/index.md",
    referenceContext: {
      pageTargets: { "architecture-page": "Architecture/index.md" },
    },
  });

  const result = await createLegacyUnsafeSinglePageCommitterForTests()
    .commit({ storageRoot: root, candidate });

  assert.equal(result.status, "committed");
  assert.equal(await fs.readFile(path.join(root, "Docs", "index.md"), "utf8"), candidate.markdown);
});

test("reference resolution introduces no network, filesystem, clock, or random behavior", () => {
  const originalFetch = globalThis.fetch;
  const originalRead = nodeFs.readFileSync;
  const originalWrite = nodeFs.writeFileSync;
  const originalNow = Date.now;
  const originalRandom = Math.random;
  let boundaryTouched = false;
  const fail = () => {
    boundaryTouched = true;
    throw new Error("external boundary touched");
  };

  globalThis.fetch = fail;
  nodeFs.readFileSync = fail;
  nodeFs.writeFileSync = fail;
  Date.now = fail;
  Math.random = fail;
  try {
    const candidate = convert([pageReference()], {
      referenceContext: {
        pageTargets: { "architecture-page": "Architecture/index.md" },
      },
    });
    assert.match(candidate.markdown, /\.\.\/Architecture\/index\.md/);
  } finally {
    globalThis.fetch = originalFetch;
    nodeFs.readFileSync = originalRead;
    nodeFs.writeFileSync = originalWrite;
    Date.now = originalNow;
    Math.random = originalRandom;
  }
  assert.equal(boundaryTouched, false);
});
