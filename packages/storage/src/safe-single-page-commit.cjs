/*
 * Purpose: Coordinates page and attachment transactions using durable journals and native filesystem evidence.
 * Used by:
 *   - packages/storage/src/internal/page-commit/operations.cjs
 *   - packages/storage/src/safe-page-commit.cjs
 *   - tests/engine/performance-optimization.test.cjs
 *   - tests/engine/safe-page-asset-bundle-migration.test.cjs
 *   - tests/engine/safe-single-page-migration.test.cjs
 */
"use strict";
const {
  randomUUID,
  fs,
  SafeTransactionMetadataStore,
  PAGE_TRANSACTIONS_DIRECTORY,
  PAGE_TRANSACTION_PHASES,
  SafeSinglePageCommitError,
  requireCanonicalPagePath,
  createPageTransactionRecord,
  createBundleTransactionRecord,
} = require("./internal/single-page-commit/shared.cjs");
const { installMethods } = require("./internal/install-methods.cjs");

// Public facade: validation and state-machine bodies live in the named method groups below.
class SafeSinglePageCommitter {

  constructor(options = {}) {
    this.fs = options.fileSystem || fs;
    this.randomId = options.randomId || randomUUID;
    this.checkpoint = options.checkpoint || (async () => {});
    if (typeof options.safeFilesystemFactory !== "function") {
      throw new TypeError("A SafeFilesystem factory is required.");
    }
    this.safeFilesystemFactory = options.safeFilesystemFactory;
    this.metadata = options.transactionMetadataStore || new SafeTransactionMetadataStore({
      fileSystem: this.fs,
      randomId: this.randomId,
      safeFilesystemFactory: this.safeFilesystemFactory,
      ...(options.manifestCheckpoint ? { checkpoint: options.manifestCheckpoint } : {}),
    });
  }
}

installMethods(SafeSinglePageCommitter.prototype, [
  require('./internal/single-page-commit/journal.cjs'),
  require('./internal/single-page-commit/evidence.cjs'),
  require('./internal/single-page-commit/page-manifest.cjs'),
  require('./internal/single-page-commit/bundle-manifest.cjs'),
  require('./internal/single-page-commit/bundle-mutation.cjs'),
  require('./internal/single-page-commit/recovery.cjs'),
  require('./internal/single-page-commit/page-publication.cjs'),
  require('./internal/single-page-commit/bundle-publication.cjs'),
]);


module.exports = {
  PAGE_TRANSACTIONS_DIRECTORY,
  PAGE_TRANSACTION_PHASES,
  SafeSinglePageCommitError,
  SafeSinglePageCommitter,
  createBundleTransactionRecord,
  createPageTransactionRecord,
  requireCanonicalPagePath,
};
