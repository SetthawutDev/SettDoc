/*
 * Purpose: Checks candidate source map behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const { createPageCandidate } = require("../../packages/sync-core/src/page-candidate.cjs");
const { createSourceMap } = require("../../packages/sync-core/src/source-map.cjs");
const {
  SafePageCommitter,
  createLegacyUnsafeSinglePageCommitterForTests,
} = require("../../packages/storage/src/safe-page-commit.cjs");

async function temporaryStorage(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-source-map-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

function mappedCandidate(markdown, mappings, pageId = "notion-page-1") {
  const sourceMap = createSourceMap({ notionPageId: pageId, markdown, blocks: mappings });
  return createPageCandidate({
    projectId: "project-1",
    pageId,
    targetRelativePath: path.join("pages", "one", "index.md"),
    markdown,
    sourceMap,
  });
}

function legacyCommitter(options = {}) {
  return createLegacyUnsafeSinglePageCommitterForTests(options);
}

async function readPageEntry(root) {
  const manifest = JSON.parse(await fs.readFile(path.join(root, ".docnest", "manifest.json"), "utf8"));
  return manifest.pages[0];
}

test("candidate and nested source-map data remain immutable", () => {
  const markdown = "# Title\n\nParagraph\n";
  const proposed = mappedCandidate(markdown, [{
    notionBlockId: "block-1",
    startOffset: 9,
    endOffset: 18,
  }]);

  assert.equal(Object.isFrozen(proposed), true);
  assert.equal(Object.isFrozen(proposed.sourceMap), true);
  assert.equal(Object.isFrozen(proposed.sourceMap.blocks), true);
  assert.equal(Object.isFrozen(proposed.sourceMap.blocks[0]), true);
});

test("page-level mapping retains Notion page identity and the local target", async (t) => {
  const root = await temporaryStorage(t);
  const proposed = mappedCandidate("# Page\n", []);

  await legacyCommitter().commit({ storageRoot: root, candidate: proposed });

  const entry = await readPageEntry(root);
  assert.equal(entry.pageId, "notion-page-1");
  assert.equal(entry.targetRelativePath, proposed.targetRelativePath);
  assert.equal(entry.sourceMap.notionPageId, "notion-page-1");
  assert.equal(entry.sourceMap.markdownHash, proposed.generatedHash);
});

test("block mappings retain stable block identity and generated string ranges", () => {
  const markdown = "alpha βeta gamma";
  const proposed = mappedCandidate(markdown, [
    { notionBlockId: "block-alpha", startOffset: 0, endOffset: 5 },
    { notionBlockId: "block-beta", startOffset: 6, endOffset: 10 },
  ]);

  assert.deepEqual(
    proposed.sourceMap.blocks.map(({ notionBlockId, startOffset, endOffset }) => ({
      notionBlockId,
      startOffset,
      endOffset,
    })),
    [
      { notionBlockId: "block-alpha", startOffset: 0, endOffset: 5 },
      { notionBlockId: "block-beta", startOffset: 6, endOffset: 10 },
    ],
  );
  assert.equal(proposed.sourceMap.offsetEncoding, "utf16_code_units");
});

test("invalid, duplicate, and out-of-range block mappings are rejected", () => {
  const markdown = "short";
  assert.throws(
    () => createSourceMap({
      notionPageId: "page-1",
      markdown,
      blocks: [{ notionBlockId: "block-1", startOffset: 0, endOffset: 99 }],
    }),
    /outside the generated Markdown/,
  );
  assert.throws(
    () => createSourceMap({
      notionPageId: "page-1",
      markdown,
      blocks: [
        { notionBlockId: "block-1", startOffset: 0, endOffset: 1 },
        { notionBlockId: "block-1", startOffset: 1, endOffset: 2 },
      ],
    }),
    /only once/,
  );
  assert.throws(
    () => createSourceMap({
      notionPageId: "page-1",
      markdown,
      blocks: [{
        notionBlockId: "block-1",
        startOffset: 0,
        endOffset: 1,
        generatedHash: "0".repeat(64),
      }],
    }),
    /does not match/,
  );
});

test("source-map metadata contains no duplicated Markdown content", () => {
  const markdown = "private generated text";
  const proposed = mappedCandidate(markdown, [{
    notionBlockId: "block-1",
    startOffset: 0,
    endOffset: markdown.length,
  }]);
  const serialized = JSON.stringify(proposed.sourceMap);

  assert.equal(serialized.includes(markdown), false);
  assert.deepEqual(Object.keys(proposed.sourceMap.blocks[0]).sort(), [
    "endOffset",
    "generatedHash",
    "notionBlockId",
    "startOffset",
  ]);
});

test("successful replacement advances Markdown and mapping together", async (t) => {
  const root = await temporaryStorage(t);
  const first = mappedCandidate("first block", [{ notionBlockId: "block-1", startOffset: 0, endOffset: 5 }]);
  const second = mappedCandidate("second block", [{ notionBlockId: "block-2", startOffset: 0, endOffset: 6 }]);
  const committer = legacyCommitter();
  await committer.commit({ storageRoot: root, candidate: first });

  await committer.commit({ storageRoot: root, candidate: second });

  const entry = await readPageEntry(root);
  assert.equal(await fs.readFile(path.join(root, second.targetRelativePath), "utf8"), second.markdown);
  assert.equal(entry.generatedHash, second.generatedHash);
  assert.deepEqual(entry.sourceMap, second.sourceMap);
});

test("an improved mapping can advance safely when Markdown is unchanged", async (t) => {
  const root = await temporaryStorage(t);
  const markdown = "same generated text";
  const first = mappedCandidate(markdown, [{ notionBlockId: "block-old", startOffset: 0, endOffset: 4 }]);
  const second = mappedCandidate(markdown, [{ notionBlockId: "block-new", startOffset: 5, endOffset: 14 }]);
  const committer = legacyCommitter();
  await committer.commit({ storageRoot: root, candidate: first });

  const result = await committer.commit({ storageRoot: root, candidate: second });

  assert.equal(result.status, "committed");
  assert.equal(result.metadataOnly, true);
  assert.equal(await fs.readFile(path.join(root, second.targetRelativePath), "utf8"), markdown);
  assert.deepEqual((await readPageEntry(root)).sourceMap, second.sourceMap);
});

test("failed staging leaves prior Markdown and prior mapping intact", async (t) => {
  const root = await temporaryStorage(t);
  const first = mappedCandidate("first block", [{ notionBlockId: "block-1", startOffset: 0, endOffset: 5 }]);
  const second = mappedCandidate("second block", [{ notionBlockId: "block-2", startOffset: 0, endOffset: 6 }]);
  await legacyCommitter().commit({ storageRoot: root, candidate: first });
  const failingFileSystem = {
    ...fs,
    async open(filePath, ...args) {
      if (path.basename(filePath).includes(".docnest-stage-")) {
        const error = new Error("synthetic staged write failure");
        error.code = "EIO";
        throw error;
      }
      return fs.open(filePath, ...args);
    },
  };

  await assert.rejects(
    legacyCommitter({ fileSystem: failingFileSystem })
      .commit({ storageRoot: root, candidate: second }),
    /synthetic staged write failure/,
  );
  assert.equal(await fs.readFile(path.join(root, first.targetRelativePath), "utf8"), first.markdown);
  assert.deepEqual((await readPageEntry(root)).sourceMap, first.sourceMap);
});

test("local-conflict blocking prevents source-map advancement", async (t) => {
  const root = await temporaryStorage(t);
  const first = mappedCandidate("first block", [{ notionBlockId: "block-1", startOffset: 0, endOffset: 5 }]);
  const second = mappedCandidate("second block", [{ notionBlockId: "block-2", startOffset: 0, endOffset: 6 }]);
  const target = path.join(root, first.targetRelativePath);
  const committer = legacyCommitter();
  await committer.commit({ storageRoot: root, candidate: first });
  await fs.writeFile(target, "local edit", "utf8");

  const result = await committer.commit({ storageRoot: root, candidate: second });

  assert.equal(result.status, "conflict");
  assert.equal(await fs.readFile(target, "utf8"), "local edit");
  assert.deepEqual((await readPageEntry(root)).sourceMap, first.sourceMap);
});

test("restart recovery cannot advance mapping ahead of the active Markdown", async (t) => {
  const root = await temporaryStorage(t);
  const first = mappedCandidate("first block", [{ notionBlockId: "block-1", startOffset: 0, endOffset: 5 }]);
  const second = mappedCandidate("second block", [{ notionBlockId: "block-2", startOffset: 0, endOffset: 6 }]);
  await legacyCommitter().commit({ storageRoot: root, candidate: first });
  const resolvedRoot = await fs.realpath(root);
  const target = path.join(resolvedRoot, second.targetRelativePath);
  const intentPath = path.join(resolvedRoot, ".docnest", "page-commit-intent.json");
  let targetInspections = 0;
  const interruptedFileSystem = {
    ...fs,
    async lstat(filePath, ...args) {
      if (filePath === target && ++targetInspections === 2) {
        const error = new Error("synthetic interruption before activation");
        error.code = "EIO";
        throw error;
      }
      return fs.lstat(filePath, ...args);
    },
  };

  await assert.rejects(
    legacyCommitter({ fileSystem: interruptedFileSystem })
      .commit({ storageRoot: root, candidate: second }),
    /synthetic interruption before activation/,
  );
  assert.equal(await fs.readFile(target, "utf8"), first.markdown);
  assert.deepEqual((await readPageEntry(root)).sourceMap, first.sourceMap);
  await fs.access(intentPath);

  const recovery = await new SafePageCommitter().recover(root);

  assert.equal(recovery.status, "not_activated");
  assert.equal(await fs.readFile(target, "utf8"), first.markdown);
  assert.deepEqual((await readPageEntry(root)).sourceMap, first.sourceMap);
  await assert.rejects(fs.access(intentPath));
});
