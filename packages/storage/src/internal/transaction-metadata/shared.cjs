/*
 * Purpose: Collects private schema dependencies for facade and behavior modules without holding per-project state.
 * Used by:
 *   - packages/storage/src/internal/transaction-metadata/filesystem.cjs
 *   - packages/storage/src/internal/transaction-metadata/journal.cjs
 *   - packages/storage/src/internal/transaction-metadata/publication.cjs
 *   - packages/storage/src/internal/transaction-metadata/recovery.cjs
 *   - packages/storage/src/safe-transaction-metadata.cjs
 */
"use strict";
module.exports = {
  ...require('./records.cjs'),
};
