/*
 * Purpose: Collects private schema dependencies for facade and behavior modules without holding per-project state.
 * Used by:
 *   - packages/storage/src/internal/page-commit/bundle-publication.cjs
 *   - packages/storage/src/internal/page-commit/conflicts.cjs
 *   - packages/storage/src/internal/page-commit/filesystem.cjs
 *   - packages/storage/src/internal/page-commit/locking.cjs
 *   - packages/storage/src/internal/page-commit/manifests.cjs
 *   - packages/storage/src/internal/page-commit/operations.cjs
 *   - packages/storage/src/internal/page-commit/page-publication.cjs
 *   - packages/storage/src/internal/page-commit/recovery.cjs
 *   - packages/storage/src/internal/page-commit/relocation.cjs
 *   - packages/storage/src/internal/page-commit/removal.cjs
 *   - packages/storage/src/safe-page-commit.cjs
 */
"use strict";
module.exports = {
  ...require('./primitives.cjs'),
  ...require('./manifest-schema.cjs'),
  ...require('./candidate-schema.cjs'),
};
