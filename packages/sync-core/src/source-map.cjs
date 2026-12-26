/*
 * Purpose: Validates the relationship between Notion block identity and generated Markdown ranges.
 * Used by:
 *   - packages/storage/src/internal/page-commit/primitives.cjs
 *   - packages/sync-core/src/markdown-converter.cjs
 *   - packages/sync-core/src/page-candidate.cjs
 *   - tests/engine/candidate-source-map.test.cjs
 *   - tests/engine/project-catalog.test.cjs
 *   - tests/engine/read-only-project-storage.test.cjs
 *   - tests/engine/scheduling-metadata.test.cjs
 *   - tests/integration/desktop-shared-sync-queue.test.cjs
 */
const { createHash } = require("node:crypto");

const SOURCE_MAP_VERSION = 1;
const OFFSET_ENCODING = "utf16_code_units";
const HASH_PATTERN = /^[a-f0-9]{64}$/;
const SOURCE_MAP_KEYS = new Set([
  "version",
  "notionPageId",
  "markdownHash",
  "markdownLength",
  "offsetEncoding",
  "blocks",
]);
const BLOCK_MAPPING_KEYS = new Set([
  "notionBlockId",
  "generatedHash",
  "startOffset",
  "endOffset",
]);

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function requireExactKeys(value, allowed, name) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new TypeError(`${name} contains unsupported metadata.`);
  }
}

// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function validateBlockShape(block, markdownLength, seenIds) {
  if (!block || typeof block !== "object" || Array.isArray(block)) {
    throw new TypeError("Each block mapping must be an object.");
  }
  requireExactKeys(block, BLOCK_MAPPING_KEYS, "Block mapping");
  if (typeof block.notionBlockId !== "string" || block.notionBlockId.length === 0) {
    throw new TypeError("notionBlockId must be a non-empty string.");
  }
  if (seenIds.has(block.notionBlockId)) {
    throw new TypeError("Each Notion block ID may appear only once in a page source map.");
  }
  if (!Number.isInteger(block.startOffset) || !Number.isInteger(block.endOffset)
    || block.startOffset < 0 || block.endOffset <= block.startOffset
    || block.endOffset > markdownLength) {
    throw new TypeError("Block mapping offsets are outside the generated Markdown.");
  }
  if (!HASH_PATTERN.test(block.generatedHash || "")) {
    throw new TypeError("Block mapping generatedHash is invalid.");
  }
  seenIds.add(block.notionBlockId);
}

// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function validatePersistedSourceMap(sourceMap) {
  if (!sourceMap || typeof sourceMap !== "object" || Array.isArray(sourceMap)) {
    throw new TypeError("A source map is required.");
  }
  requireExactKeys(sourceMap, SOURCE_MAP_KEYS, "Source map");
  if (sourceMap.version !== SOURCE_MAP_VERSION
    || typeof sourceMap.notionPageId !== "string" || sourceMap.notionPageId.length === 0
    || !HASH_PATTERN.test(sourceMap.markdownHash || "")
    || !Number.isInteger(sourceMap.markdownLength) || sourceMap.markdownLength < 0
    || sourceMap.offsetEncoding !== OFFSET_ENCODING
    || !Array.isArray(sourceMap.blocks)) {
    throw new TypeError("The source map metadata is invalid.");
  }

  const seenIds = new Set();
  for (const block of sourceMap.blocks) {
    validateBlockShape(block, sourceMap.markdownLength, seenIds);
  }
  return sourceMap;
}

// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function validateSourceMapForMarkdown(sourceMap, { notionPageId, markdown, markdownHash }) {
  validatePersistedSourceMap(sourceMap);
  if (sourceMap.notionPageId !== notionPageId
    || sourceMap.markdownHash !== markdownHash
    || sourceMap.markdownLength !== markdown.length) {
    throw new TypeError("The source map does not describe this generated page.");
  }

  const blocks = sourceMap.blocks.map((block) => {
    const segmentHash = sha256(markdown.slice(block.startOffset, block.endOffset));
    if (segmentHash !== block.generatedHash) {
      throw new TypeError("A block mapping hash does not match its generated segment.");
    }
    return Object.freeze({ ...block });
  });
  return Object.freeze({ ...sourceMap, blocks: Object.freeze(blocks) });
}

function createSourceMap({ notionPageId, markdown, blocks = [] }) {
  if (typeof notionPageId !== "string" || notionPageId.length === 0) {
    throw new TypeError("notionPageId must be a non-empty string.");
  }
  if (typeof markdown !== "string") throw new TypeError("markdown must be a string.");
  if (!Array.isArray(blocks)) throw new TypeError("blocks must be an array.");

  const normalizedBlocks = blocks.map((block) => {
    if (!block || typeof block !== "object" || Array.isArray(block)) {
      throw new TypeError("Each block mapping must be an object.");
    }
    const allowedInputKeys = new Set(["notionBlockId", "generatedHash", "startOffset", "endOffset"]);
    requireExactKeys(block, allowedInputKeys, "Block mapping");
    const segment = markdown.slice(block.startOffset, block.endOffset);
    const generatedHash = sha256(segment);
    if (block.generatedHash !== undefined && block.generatedHash !== generatedHash) {
      throw new TypeError("A block mapping hash does not match its generated segment.");
    }
    return {
      notionBlockId: block.notionBlockId,
      generatedHash,
      startOffset: block.startOffset,
      endOffset: block.endOffset,
    };
  });

  const sourceMap = {
    version: SOURCE_MAP_VERSION,
    notionPageId,
    markdownHash: sha256(markdown),
    markdownLength: markdown.length,
    offsetEncoding: OFFSET_ENCODING,
    blocks: normalizedBlocks,
  };
  return validateSourceMapForMarkdown(sourceMap, {
    notionPageId,
    markdown,
    markdownHash: sourceMap.markdownHash,
  });
}

module.exports = {
  createSourceMap,
  validatePersistedSourceMap,
  validateSourceMapForMarkdown,
};
