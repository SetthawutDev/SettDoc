/*
 * Purpose: Checks markdown converter behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const nodeFs = require("node:fs");

const { convertPageToCandidate } = require("../../packages/sync-core/src/markdown-converter.cjs");
const { createPageCandidate } = require("../../packages/sync-core/src/page-candidate.cjs");

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function richText(text, options = {}) {
  return [{ text, ...options }];
}

function page(blocks, title = "Page") {
  return { pageId: "notion-page-1", title, blocks };
}

function convert(blocks, title) {
  return convertPageToCandidate({
    projectId: "project-1",
    targetRelativePath: "docs/page.md",
    page: page(blocks, title),
  });
}

test("conversion is deterministic and does not mutate normalized input", () => {
  const input = page([
    { id: "block-1", type: "paragraph", richText: richText("Hello") },
    { id: "block-2", type: "divider" },
  ]);
  const before = structuredClone(input);

  const first = convertPageToCandidate({
    projectId: "project-1",
    targetRelativePath: "docs/page.md",
    page: input,
  });
  const second = convertPageToCandidate({
    projectId: "project-1",
    targetRelativePath: "docs/page.md",
    page: input,
  });

  assert.deepEqual(input, before);
  assert.deepEqual(first, second);
  assert.equal(first.generatedHash, second.generatedHash);
  assert.equal(Object.isFrozen(first), true);
});

const renderingCases = [
  {
    name: "paragraph and rich text",
    block: {
      id: "paragraph",
      type: "paragraph",
      richText: [
        { text: "Plain " },
        { text: "bold", bold: true },
        { text: " italic", italic: true },
        { text: " strike", strikethrough: true },
        { text: " code", code: true },
        { text: " link", href: "https://example.com" },
      ],
    },
    output: "Plain **bold*** italic*~~ strike~~` code`[ link](https://example.com/)",
  },
  {
    name: "heading",
    block: { id: "heading", type: "heading", level: 2, richText: richText("Heading") },
    output: "## Heading",
  },
  {
    name: "bulleted list item",
    block: { id: "bullet", type: "bulleted_list_item", richText: richText("Bullet") },
    output: "- Bullet",
  },
  {
    name: "numbered list item",
    block: { id: "number", type: "numbered_list_item", richText: richText("Numbered") },
    output: "1. Numbered",
  },
  {
    name: "to-do",
    block: { id: "todo", type: "to_do", checked: true, richText: richText("Done") },
    output: "- [x] Done",
  },
  {
    name: "quote",
    block: { id: "quote", type: "quote", richText: richText("Line one\nLine two") },
    output: "> Line one\n> Line two",
  },
  {
    name: "divider",
    block: { id: "divider", type: "divider" },
    output: "---",
  },
  {
    name: "code",
    block: { id: "code", type: "code", language: "js", code: "const value = 1;" },
    output: "```js\nconst value = 1;\n```",
  },
  {
    name: "callout",
    block: { id: "callout", type: "callout", emoji: "⚠️", richText: richText("Watch") },
    output: "> ⚠️ Watch",
  },
  {
    name: "toggle",
    block: { id: "toggle", type: "toggle", richText: richText("More") },
    output: "<details>\n<summary>More</summary>\n</details>",
  },
  {
    name: "equation",
    block: { id: "equation", type: "equation", expression: "x^2 + y^2" },
    output: "$$\nx^2 + y^2\n$$",
  },
  {
    name: "bookmark",
    block: { id: "bookmark", type: "bookmark", url: "https://example.com/docs", caption: richText("Docs") },
    output: "[Docs](https://example.com/docs)",
  },
  {
    name: "image reference",
    block: {
      id: "image",
      type: "image",
      assetReference: { referenceId: "image-ref", name: "diagram.png" },
      caption: richText("Diagram"),
    },
    output: "Diagram",
  },
  {
    name: "file reference",
    block: {
      id: "file",
      type: "file",
      assetReference: { referenceId: "file-ref", name: "notes.txt" },
    },
    output: "notes.txt",
  },
  {
    name: "page reference",
    block: {
      id: "page-reference",
      type: "page_reference",
      targetPageId: "child-page",
      label: "Child",
    },
    output: "Child",
  },
];

for (const renderingCase of renderingCases) {
  test(`renders ${renderingCase.name}`, () => {
    const candidate = convert([renderingCase.block]);
    assert.equal(candidate.markdown, `# Page\n\n${renderingCase.output}\n`);
    assert.equal(
      candidate.markdown.slice(
        candidate.sourceMap.blocks[0].startOffset,
        candidate.sourceMap.blocks[0].endOffset,
      ),
      renderingCase.output,
    );
  });
}

test("source-map ranges and hashes match exact sequential block output", () => {
  const candidate = convert([
    { id: "first", type: "paragraph", richText: richText("First") },
    { id: "divider", type: "divider" },
    { id: "last", type: "paragraph", richText: richText("Last") },
  ]);

  assert.equal(candidate.sourceMap.blocks.length, 3);
  for (const mapping of candidate.sourceMap.blocks) {
    const segment = candidate.markdown.slice(mapping.startOffset, mapping.endOffset);
    assert.equal(mapping.generatedHash, sha256(segment));
  }
  assert.deepEqual(
    candidate.sourceMap.blocks.map((mapping) =>
      candidate.markdown.slice(mapping.startOffset, mapping.endOffset)),
    ["First", "---", "Last"],
  );
});

test("UTF-16 offsets remain exact for emoji and non-ASCII text", () => {
  const text = "Emoji 😀 café";
  const candidate = convert([{ id: "unicode", type: "paragraph", richText: richText(text) }]);
  const mapping = candidate.sourceMap.blocks[0];
  const segment = candidate.markdown.slice(mapping.startOffset, mapping.endOffset);

  assert.equal(segment, text);
  assert.equal(mapping.endOffset - mapping.startOffset, text.length);
  assert.notEqual(text.length, Array.from(text).length);
  assert.equal(candidate.sourceMap.offsetEncoding, "utf16_code_units");
});

test("nested mappings intentionally overlap and identify exact generated segments", () => {
  const candidate = convert([{
    id: "parent",
    type: "bulleted_list_item",
    richText: richText("Parent"),
    children: [{
      id: "child",
      type: "bulleted_list_item",
      richText: richText("Child"),
    }],
  }]);
  const parent = candidate.sourceMap.blocks.find((mapping) => mapping.notionBlockId === "parent");
  const child = candidate.sourceMap.blocks.find((mapping) => mapping.notionBlockId === "child");

  assert.equal(candidate.markdown, "# Page\n\n- Parent\n  - Child\n");
  assert.equal(candidate.markdown.slice(parent.startOffset, parent.endOffset), "- Parent\n  - Child");
  assert.equal(candidate.markdown.slice(child.startOffset, child.endOffset), "  - Child");
  assert.ok(parent.startOffset <= child.startOffset && parent.endOffset >= child.endOffset);
});

test("consecutive numbered items use deterministic sequential numbering", () => {
  const candidate = convert([
    { id: "one", type: "numbered_list_item", richText: richText("One") },
    { id: "two", type: "numbered_list_item", richText: richText("Two") },
    { id: "paragraph", type: "paragraph", richText: richText("Break") },
    { id: "three", type: "numbered_list_item", richText: richText("Again") },
  ]);

  assert.equal(candidate.markdown, "# Page\n\n1. One\n\n2. Two\n\nBreak\n\n1. Again\n");
});

test("unsupported blocks render a stable fallback without corrupting siblings", () => {
  const blocks = [
    { id: "unknown-1", type: "future_widget" },
    { id: "after", type: "paragraph", richText: richText("Still rendered") },
  ];

  const first = convert(blocks);
  const second = convert(blocks);

  assert.equal(first.markdown, [
    "# Page",
    "",
    "> Unsupported Notion block `future_widget` (ID: `unknown-1`)",
    "",
    "Still rendered",
    "",
  ].join("\n"));
  assert.deepEqual(first, second);
  assert.equal(first.sourceMap.blocks.length, 2);
});

test("malformed or SDK-shaped input is rejected clearly", () => {
  assert.throws(
    () => convert([{ type: "paragraph", richText: richText("Missing ID") }]),
    /id must be a non-empty string/,
  );
  assert.throws(
    () => convert([{ id: "bad-heading", type: "heading", level: 8, richText: [] }]),
    /level must be 1, 2, or 3/,
  );
  assert.throws(
    () => convert([{
      id: "sdk-block",
      type: "paragraph",
      paragraph: { rich_text: [] },
    }]),
    /unsupported fields/,
  );
});

test("conversion performs no filesystem, network, clock, or random work", () => {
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
    const candidate = convert([{ id: "pure", type: "paragraph", richText: richText("Pure") }]);
    assert.equal(candidate.markdown, "# Page\n\nPure\n");
  } finally {
    globalThis.fetch = originalFetch;
    nodeFs.readFileSync = originalRead;
    nodeFs.writeFileSync = originalWrite;
    Date.now = originalNow;
    Math.random = originalRandom;
  }
  assert.equal(boundaryTouched, false);
});

test("converter output passes through existing Page Candidate validation", () => {
  const converted = convert([{ id: "block", type: "paragraph", richText: richText("Validated") }]);
  const revalidated = createPageCandidate(converted);

  assert.deepEqual(revalidated, converted);
});
