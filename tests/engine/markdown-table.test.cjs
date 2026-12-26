/*
 * Purpose: Checks markdown table behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");

const { convertPageToCandidate } = require("../../packages/sync-core/src/markdown-converter.cjs");
const { createPageCandidate } = require("../../packages/sync-core/src/page-candidate.cjs");

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function richText(text, options = {}) {
  return [{ text, ...options }];
}

function row(id, cells) {
  return {
    id,
    type: "table_row",
    cells: cells.map((cell) => typeof cell === "string" ? richText(cell) : cell),
  };
}

function table(children, options = {}) {
  return {
    id: options.id || "table-1",
    type: "table",
    ...(options.hasHeaderRow === undefined ? {} : { hasHeaderRow: options.hasHeaderRow }),
    children,
  };
}

function convert(block) {
  return convertPageToCandidate({
    projectId: "project-1",
    targetRelativePath: "docs/table.md",
    page: { pageId: "page-1", title: "Tables", blocks: [block] },
  });
}

function mappedSegment(candidate, blockId) {
  const mapping = candidate.sourceMap.blocks.find((entry) => entry.notionBlockId === blockId);
  assert.ok(mapping, `missing source mapping for ${blockId}`);
  return {
    mapping,
    segment: candidate.markdown.slice(mapping.startOffset, mapping.endOffset),
  };
}

test("renders a basic two-column table with its first row as an explicit header", () => {
  const candidate = convert(table([
    row("header", ["Name", "Status"]),
    row("docnest", ["DocNest", "Active"]),
  ], { hasHeaderRow: true }));

  assert.equal(candidate.markdown, [
    "# Tables",
    "",
    "| Name | Status |",
    "| --- | --- |",
    "| DocNest | Active |",
    "",
  ].join("\n"));
});

test("preserves the order of multiple table rows", () => {
  const candidate = convert(table([
    row("header", ["Name", "Status"]),
    row("first", ["DocNest", "Active"]),
    row("second", ["Archive", "Paused"]),
  ], { hasHeaderRow: true }));

  assert.match(candidate.markdown, /\| DocNest \| Active \|\n\| Archive \| Paused \|/);
});

test("uses a blank synthetic header when no Notion header row is indicated", () => {
  const candidate = convert(table([
    row("first", ["DocNest", "Active"]),
    row("second", ["Archive", "Paused"]),
  ]));

  assert.equal(candidate.markdown, [
    "# Tables",
    "",
    "|  |  |",
    "| --- | --- |",
    "| DocNest | Active |",
    "| Archive | Paused |",
    "",
  ].join("\n"));
});

test("renders existing rich-text annotations inside cells", () => {
  const candidate = convert(table([
    row("header", ["Name", "Link"]),
    row("rich", [
      [{ text: "DocNest", bold: true }],
      [{ text: "Docs", href: "https://example.com/docs" }],
    ]),
  ], { hasHeaderRow: true }));

  assert.match(candidate.markdown, /\| \*\*DocNest\*\* \| \[Docs\]\(https:\/\/example\.com\/docs\) \|/);
});

test("escapes pipe separators and normalizes cell line breaks", () => {
  const candidate = convert(table([
    row("header", ["Expression", "Notes"]),
    row("values", ["A | B", "Line one\r\nLine two\rLine three\nLine four"]),
  ], { hasHeaderRow: true }));

  assert.match(candidate.markdown, /\| A \\\| B \| Line one<br>Line two<br>Line three<br>Line four \|/);
});

test("rejects malformed tables and inconsistent column counts clearly", () => {
  assert.throws(() => convert(table([])), /at least one table_row/);
  assert.throws(
    () => convert(table([row("one", ["A", "B"]), row("two", ["C"])])),
    /consistent column counts/,
  );
  assert.throws(
    () => convert(table([{ id: "paragraph", type: "paragraph", richText: richText("No") }])),
    /only table_row blocks/,
  );
  assert.throws(
    () => convert(row("orphan", ["A"])),
    /must be a child of a table block/,
  );
});

test("maps the complete table and each row to exact generated substrings", () => {
  const candidate = convert(table([
    row("header", ["Name", "Status"]),
    row("body", ["DocNest", "Active"]),
  ], { id: "table-map", hasHeaderRow: true }));
  const tableMapping = mappedSegment(candidate, "table-map");
  const headerMapping = mappedSegment(candidate, "header");
  const bodyMapping = mappedSegment(candidate, "body");

  assert.equal(tableMapping.segment, [
    "| Name | Status |",
    "| --- | --- |",
    "| DocNest | Active |",
  ].join("\n"));
  assert.equal(headerMapping.segment, "| Name | Status |");
  assert.equal(bodyMapping.segment, "| DocNest | Active |");
  for (const { mapping, segment } of [tableMapping, headerMapping, bodyMapping]) {
    assert.equal(mapping.generatedHash, sha256(segment));
  }
  assert.ok(tableMapping.mapping.startOffset <= headerMapping.mapping.startOffset);
  assert.ok(tableMapping.mapping.endOffset >= bodyMapping.mapping.endOffset);
});

test("row mappings exclude the synthetic header while preserving every source row", () => {
  const candidate = convert(table([
    row("first", ["A", "B"]),
    row("second", ["C", "D"]),
  ]));

  assert.equal(mappedSegment(candidate, "first").segment, "| A | B |");
  assert.equal(mappedSegment(candidate, "second").segment, "| C | D |");
  assert.equal(candidate.sourceMap.blocks.length, 3);
});

test("table conversion is deterministic and does not mutate its input", () => {
  const input = table([
    row("header", ["Name", "Status"]),
    row("body", ["DocNest", "Active"]),
  ], { hasHeaderRow: true });
  const before = structuredClone(input);

  const first = convert(input);
  const second = convert(input);

  assert.deepEqual(first, second);
  assert.deepEqual(input, before);
  assert.equal(Object.isFrozen(first), true);
});

test("table offsets use JavaScript UTF-16 units for Unicode and emoji", () => {
  const candidate = convert(table([
    row("header", ["Icon", "Name"]),
    row("unicode", ["😀", "café"]),
  ], { hasHeaderRow: true }));
  const { mapping, segment } = mappedSegment(candidate, "unicode");

  assert.equal(segment, "| 😀 | café |");
  assert.equal(mapping.endOffset - mapping.startOffset, segment.length);
  assert.notEqual(segment.length, Array.from(segment).length);
  assert.equal(candidate.sourceMap.offsetEncoding, "utf16_code_units");
});

test("table converter output passes existing Page Candidate validation", () => {
  const candidate = convert(table([
    row("header", ["Name", "Status"]),
    row("body", ["DocNest", "Active"]),
  ], { hasHeaderRow: true }));

  assert.deepEqual(createPageCandidate(candidate), candidate);
});
