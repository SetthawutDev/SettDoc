/*
 * Purpose: Collects private schema dependencies for facade and behavior modules without holding per-project state.
 * Used by:
 *   - packages/storage/src/internal/managed-mutation/journal.cjs
 *   - packages/storage/src/internal/managed-mutation/manifest.cjs
 *   - packages/storage/src/internal/managed-mutation/mutation.cjs
 *   - packages/storage/src/internal/managed-mutation/publication.cjs
 *   - packages/storage/src/internal/managed-mutation/recovery.cjs
 *   - packages/storage/src/safe-managed-mutation.cjs
 */
"use strict";
module.exports = {
  ...require('./records.cjs'),
};
