/*
 * Purpose: Owns project locks and routes checked page, bundle, relocation, removal, and legacy-recovery operations.
 * Used by:
 *   - packages/storage/src/internal/managed-mutation/records.cjs
 *   - packages/storage/src/internal/single-page-commit/page-records.cjs
 *   - packages/storage/src/internal/transaction-metadata/records.cjs
 *   - packages/storage/src/migration-foundation.cjs
 *   - packages/storage/src/read-only-project-storage.cjs
 *   - packages/storage/src/runtime-storage-state.cjs
 *   - packages/storage/src/sync-project-storage.cjs
 *   - tests/engine/candidate-source-map.test.cjs
 *   - tests/engine/reference-resolution.test.cjs
 *   - tests/engine/safe-page-asset-bundle-migration.test.cjs
 *   - tests/engine/safe-page-commit.test.cjs
 *   - tests/engine/safe-remaining-storage-mutations.test.cjs
 *   - tests/engine/safe-single-page-migration.test.cjs
 *   - tests/engine/storage-destination-availability.test.cjs
 *   - tests/helpers/native-storage.cjs
 *   - tests/helpers/r04b1-restore-demo.cjs
 *   - tests/helpers/r04b2-restore-demo.cjs
 *   - tests/helpers/safe-page-asset-commit-fixture.cjs
 *   - tests/integration/restart-recovery.test.cjs
 */
"use strict";
const {
  fs,
  randomUUID,
  LEGACY_UNSAFE_STORAGE_MUTATION_TEST_TOKEN,
  SafePageCommitError,
  validateManifest,
  snapshotRemovalCandidate,
} = require("./internal/page-commit/shared.cjs");
const { installMethods } = require("./internal/install-methods.cjs");

// Public facade: validation and state-machine bodies live in the named method groups below.
class SafePageCommitter {

  constructor(options = {}) {
    this.fs = options.fileSystem || fs;
    this.randomId = options.randomId || randomUUID;
    this.allowLegacyUnsafeMutationForTests =
      options[LEGACY_UNSAFE_STORAGE_MUTATION_TEST_TOKEN]
        === LEGACY_UNSAFE_STORAGE_MUTATION_TEST_TOKEN;
    this.safeSinglePageCommitter = null;
    this.safeManagedMutationCommitter = null;
    if (typeof options.safeFilesystemFactory === "function") {
      const { SafeSinglePageCommitter } = require("./safe-single-page-commit.cjs");
      const { SafeManagedMutationCommitter } = require("./safe-managed-mutation.cjs");
      this.safeSinglePageCommitter = new SafeSinglePageCommitter({
        fileSystem: this.fs,
        randomId: this.randomId,
        safeFilesystemFactory: options.safeFilesystemFactory,
        ...(options.transactionMetadataStore
          ? { transactionMetadataStore: options.transactionMetadataStore }
          : {}),
        ...(options.safeCommitCheckpoint
          ? { checkpoint: options.safeCommitCheckpoint }
          : {}),
        ...(options.manifestCheckpoint
          ? { manifestCheckpoint: options.manifestCheckpoint }
          : {}),
      });
      this.safeManagedMutationCommitter = new SafeManagedMutationCommitter({
        fileSystem: this.fs,
        randomId: this.randomId,
        safeFilesystemFactory: options.safeFilesystemFactory,
        ...(options.transactionMetadataStore
          ? { transactionMetadataStore: options.transactionMetadataStore }
          : {}),
        ...(options.safeCommitCheckpoint
          ? { checkpoint: options.safeCommitCheckpoint }
          : {}),
        ...(options.manifestCheckpoint
          ? { manifestCheckpoint: options.manifestCheckpoint }
          : {}),
      });
    }
  }
}

installMethods(SafePageCommitter.prototype, [
  require('./internal/page-commit/operations.cjs'),
  require('./internal/page-commit/filesystem.cjs'),
  require('./internal/page-commit/locking.cjs'),
  require('./internal/page-commit/manifests.cjs'),
  require('./internal/page-commit/conflicts.cjs'),
  require('./internal/page-commit/recovery.cjs'),
  require('./internal/page-commit/removal.cjs'),
  require('./internal/page-commit/relocation.cjs'),
  require('./internal/page-commit/bundle-publication.cjs'),
  require('./internal/page-commit/page-publication.cjs'),
]);


function createLegacyUnsafeSinglePageCommitterForTests(options = {}) {
  return new SafePageCommitter({
    ...options,
    [LEGACY_UNSAFE_STORAGE_MUTATION_TEST_TOKEN]: LEGACY_UNSAFE_STORAGE_MUTATION_TEST_TOKEN,
  });
}

function createLegacyUnsafePageAssetBundleCommitterForTests(options = {}) {
  return new SafePageCommitter({
    ...options,
    [LEGACY_UNSAFE_STORAGE_MUTATION_TEST_TOKEN]: LEGACY_UNSAFE_STORAGE_MUTATION_TEST_TOKEN,
  });
}

module.exports = {
  SafePageCommitError,
  SafePageCommitter,
  createLegacyUnsafePageAssetBundleCommitterForTests,
  createLegacyUnsafeSinglePageCommitterForTests,
  validateManifest,
  snapshotRemovalCandidate,
};
