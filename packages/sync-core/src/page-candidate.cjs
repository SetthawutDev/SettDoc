/*
 * Purpose: Validates generated page candidates and their content hashes before storage authorization.
 * Used by:
 *   - packages/sync-core/src/markdown-converter.cjs
 *   - tests/engine/candidate-source-map.test.cjs
 *   - tests/engine/markdown-converter.test.cjs
 *   - tests/engine/markdown-table.test.cjs
 *   - tests/engine/notion-reader.test.cjs
 *   - tests/engine/page-retrieval.test.cjs
 *   - tests/engine/project-catalog.test.cjs
 *   - tests/engine/read-only-project-storage.test.cjs
 *   - tests/engine/reference-resolution.test.cjs
 *   - tests/engine/safe-page-commit.test.cjs
 *   - tests/engine/safe-single-page-migration.test.cjs
 *   - tests/engine/scheduling-metadata.test.cjs
 *   - tests/integration/desktop-shared-sync-queue.test.cjs
 */
const { createHash } = require("node:crypto");
const { createSourceMap, validateSourceMapForMarkdown } = require("./source-map.cjs");

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function requireNonEmptyString(value, name) {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`${name} must be a non-empty string.`);
  }
  return value;
}

/**
 * Creates the immutable output proposed by sync-core. This object describes
 * generated output only; it grants no permission to mutate local storage.
 */
function createPageCandidate(input) {
  if (!input || typeof input !== "object") {
    throw new TypeError("A page candidate is required.");
  }

  const projectId = requireNonEmptyString(input.projectId, "projectId");
  const pageId = requireNonEmptyString(input.pageId, "pageId");
  const targetRelativePath = requireNonEmptyString(
    input.targetRelativePath,
    "targetRelativePath",
  );
  if (typeof input.markdown !== "string") {
    throw new TypeError("markdown must be a string.");
  }
  const markdown = input.markdown;
  const generatedHash = sha256(markdown);

  if (input.generatedHash !== undefined && input.generatedHash !== generatedHash) {
    throw new TypeError("generatedHash does not match the generated Markdown.");
  }

  const sourceMap = input.sourceMap === undefined
    ? createSourceMap({ notionPageId: pageId, markdown })
    : validateSourceMapForMarkdown(input.sourceMap, {
      notionPageId: pageId,
      markdown,
      markdownHash: generatedHash,
    });

  return Object.freeze({
    projectId,
    pageId,
    targetRelativePath,
    markdown,
    generatedHash,
    sourceMap,
  });
}

module.exports = { createPageCandidate };
