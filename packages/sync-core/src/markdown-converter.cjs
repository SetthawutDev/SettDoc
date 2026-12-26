/*
 * Purpose: Converts normalized blocks into candidate Markdown and source mapping without filesystem or network effects.
 * Used by:
 *   - packages/sync-core/src/conflict-resolver.cjs
 *   - packages/sync-core/src/internal/sync-run/shared.cjs
 *   - tests/engine/asset-planning-retrieval.test.cjs
 *   - tests/engine/conflict-resolution.test.cjs
 *   - tests/engine/markdown-converter.test.cjs
 *   - tests/engine/markdown-table.test.cjs
 *   - tests/engine/migration-foundation.test.cjs
 *   - tests/engine/notion-reader.test.cjs
 *   - tests/engine/project-cleanup.test.cjs
 *   - tests/engine/reference-resolution.test.cjs
 *   - tests/engine/safe-managed-removal.test.cjs
 *   - tests/engine/safe-page-asset-bundle-migration.test.cjs
 *   - tests/engine/safe-remaining-storage-mutations.test.cjs
 *   - tests/helpers/r04b2-restore-demo.cjs
 *   - tests/helpers/safe-page-asset-commit-fixture.cjs
 *   - tests/helpers/sync-reconciliation-engine-fixture.cjs
 *   - tests/integration/desktop-conflicts.test.cjs
 *   - tests/integration/desktop-project-removal.test.cjs
 *   - tests/integration/restart-recovery.test.cjs
 */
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
