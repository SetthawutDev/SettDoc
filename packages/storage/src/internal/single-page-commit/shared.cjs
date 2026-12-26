/*
 * Purpose: Collects private schema dependencies for facade and behavior modules without holding per-project state.
 * Used by:
 *   - packages/storage/src/internal/single-page-commit/bundle-manifest.cjs
 *   - packages/storage/src/internal/single-page-commit/bundle-mutation.cjs
 *   - packages/storage/src/internal/single-page-commit/bundle-publication.cjs
 *   - packages/storage/src/internal/single-page-commit/evidence.cjs
 *   - packages/storage/src/internal/single-page-commit/journal.cjs
 *   - packages/storage/src/internal/single-page-commit/page-manifest.cjs
 *   - packages/storage/src/internal/single-page-commit/page-publication.cjs
 *   - packages/storage/src/internal/single-page-commit/recovery.cjs
 *   - packages/storage/src/safe-single-page-commit.cjs
 */
"use strict";
module.exports = {
  ...require('./primitives.cjs'),
  ...require('./page-records.cjs'),
  ...require('./bundle-records.cjs'),
  ...require('./manifest-schema.cjs'),
};
