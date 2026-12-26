/*
 * Purpose: Provides controlled native storage fixtures so safety tests do not depend on private projects or credentials.
 * Used by:
 *   - tests/engine/conflict-resolution.test.cjs
 *   - tests/engine/incremental-child-pages.test.cjs
 *   - tests/engine/keyword-search.test.cjs
 *   - tests/engine/migration-foundation.test.cjs
 *   - tests/engine/page-retrieval.test.cjs
 *   - tests/engine/performance-optimization.test.cjs
 *   - tests/engine/project-catalog.test.cjs
 *   - tests/engine/read-only-files.test.cjs
 *   - tests/engine/read-only-project-storage.test.cjs
 *   - tests/engine/runtime-storage-integration.test.cjs
 *   - tests/engine/safe-managed-removal.test.cjs
 *   - tests/engine/scheduling-metadata.test.cjs
 *   - tests/engine/settings-legacy-compatibility.test.cjs
 *   - tests/helpers/automatic-sync-qa.cjs
 *   - tests/helpers/sync-reconciliation-engine-fixture.cjs
 *   - tests/integration/desktop-runtime-storage-policy.test.cjs
 *   - tests/integration/desktop-shared-sync-queue.test.cjs
 */
"use strict";
const { nativeHelperSources } = require("../../packages/platform-macos/src/native-helper-sources.cjs");


const { before, after } = require("node:test");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { MacOSSafeFilesystem } = require("../../packages/platform-macos/src/safe-filesystem.cjs");
const { createSafeFilesystemCommandExecutor } = require("../../packages/platform-macos/src/safe-filesystem-command-executor.cjs");
const { SafePageCommitter } = require("../../packages/storage/src/safe-page-commit.cjs");
const { SyncProjectStorage } = require("../../packages/storage/src/sync-project-storage.cjs");

// Each test process owns a temporary production helper. No legacy unsafe fallback.
let buildDirectory;
let helperExecutable;
before(async () => {
  buildDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-system-native-"));
  helperExecutable = path.join(buildDirectory, "safe-filesystem");
  await promisify(execFile)("/usr/bin/xcrun", [
    "clang", "-std=c11", "-Wall", "-Wextra", "-Werror", "-Wpedantic",
    "-Wconversion", "-Wshadow", "-Wformat=2", "-Wstrict-prototypes",
    "-Wmissing-prototypes",
    ...nativeHelperSources(path.resolve(__dirname, "../../packages/platform-macos/native/docnest-safe-filesystem.c")),
    "-o", helperExecutable,
  ], { shell: false, encoding: "utf8", maxBuffer: 16 * 1024 });
});
after(async () => {
  if (buildDirectory) await fs.rm(buildDirectory, { recursive: true, force: true });
});

function nativeFilesystem(rootPath) {
  return new MacOSSafeFilesystem({ rootPath, helperExecutable,
    executor: createSafeFilesystemCommandExecutor(helperExecutable) });
}
function createCommitter(options = {}) {
  return new SafePageCommitter({ safeFilesystemFactory: nativeFilesystem, ...options });
}
function createStorage(options = {}) {
  return new SyncProjectStorage({ committer: createCommitter(), ...options });
}
module.exports = { nativeFilesystem, createCommitter, createStorage };
