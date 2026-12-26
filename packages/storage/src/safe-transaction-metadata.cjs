/*
 * Purpose: Publishes immutable transaction records and manifests, preserving the distinction between mutation and durability.
 * Used by:
 *   - packages/storage/src/internal/managed-mutation/records.cjs
 *   - packages/storage/src/internal/single-page-commit/primitives.cjs
 *   - packages/storage/src/migration-foundation.cjs
 *   - packages/storage/src/runtime-storage-state.cjs
 *   - tests/engine/migration-foundation.test.cjs
 *   - tests/engine/performance-optimization.test.cjs
 *   - tests/engine/safe-transaction-metadata.paths.test.cjs
 *   - tests/helpers/safe-transaction-metadata-fixture.cjs
 */
"use strict";
const {
  fs,
  randomUUID,
  TRANSACTION_SCHEMA_VERSION,
  TRANSACTIONS_DIRECTORY,
  QUARANTINE_DIRECTORY,
  MANIFEST_RELATIVE_PATH,
  TRANSACTION_PHASES,
  SafeTransactionMetadataError,
  requireStorageRelativePath,
  createTransactionRecord,
} = require("./internal/transaction-metadata/shared.cjs");
const { installMethods } = require("./internal/install-methods.cjs");

// Public facade: validation and state-machine bodies live in the named method groups below.
class SafeTransactionMetadataStore {

  constructor(options = {}) {
    this.fs = options.fileSystem || fs;
    this.randomId = options.randomId || randomUUID;
    this.checkpoint = options.checkpoint || (async () => {});
    if (typeof options.safeFilesystemFactory !== "function") {
      throw new TypeError("A SafeFilesystem factory is required.");
    }
    if (typeof this.randomId !== "function" || typeof this.checkpoint !== "function") {
      throw new TypeError("Valid transaction metadata dependencies are required.");
    }
    this.safeFilesystemFactory = options.safeFilesystemFactory;
  }
}

installMethods(SafeTransactionMetadataStore.prototype, [
  require('./internal/transaction-metadata/filesystem.cjs'),
  require('./internal/transaction-metadata/journal.cjs'),
  require('./internal/transaction-metadata/publication.cjs'),
  require('./internal/transaction-metadata/recovery.cjs'),
]);


module.exports = {
  MANIFEST_RELATIVE_PATH,
  QUARANTINE_DIRECTORY,
  SafeTransactionMetadataError,
  SafeTransactionMetadataStore,
  TRANSACTIONS_DIRECTORY,
  TRANSACTION_PHASES,
  TRANSACTION_SCHEMA_VERSION,
  createTransactionRecord,
  requireStorageRelativePath,
};
