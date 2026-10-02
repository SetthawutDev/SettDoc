const { createPageCandidate } = require("./page-candidate.cjs");
const { createSourceMap } = require("./source-map.cjs");
const { createNormalizedPage } = require("./normalized-page.cjs");
const { renderNormalizedPage } = require("./markdown-renderer.cjs");
const {
  resolveReferenceTargets,
  validateMirrorRelativePath,
} = require("./reference-context.cjs");

function requireNonEmptyString(value, name) {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`${name} must be a non-empty string.`);
  }
  return value;
}

/**
 * Purely converts normalized Notion-derived data into a storage-independent
 * candidate. The caller remains responsible for choosing the target path.
 */
function convertPageToCandidate({
  projectId,
  targetRelativePath,
  page,
  referenceContext,
}) {
  requireNonEmptyString(projectId, "projectId");
  validateMirrorRelativePath(targetRelativePath, "targetRelativePath");
  const normalizedPage = createNormalizedPage(page);
  const references = resolveReferenceTargets(referenceContext, targetRelativePath);
  const rendered = renderNormalizedPage(normalizedPage, { references });
  const sourceMap = createSourceMap({
    notionPageId: normalizedPage.pageId,
    markdown: rendered.markdown,
    blocks: rendered.blockMappings,
  });

  return createPageCandidate({
    projectId,
    pageId: normalizedPage.pageId,
    targetRelativePath,
    markdown: rendered.markdown,
    sourceMap,
  });
}

module.exports = { convertPageToCandidate };
