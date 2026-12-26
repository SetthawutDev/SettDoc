/*
 * Purpose: Defines the complete native translation-unit list shared by development, packaging, and tests.
 * Used by:
 *   - apps/desktop/main/src/sync-runtime.cjs
 *   - apps/desktop/packaging/build.cjs
 *   - tests/engine/project-cleanup.test.cjs
 *   - tests/engine/safe-page-asset-bundle-migration.test.cjs
 *   - tests/engine/safe-remaining-storage-mutations.test.cjs
 *   - tests/engine/safe-single-page-migration.test.cjs
 *   - tests/helpers/native-safe-filesystem-fixture.cjs
 *   - tests/helpers/native-storage.cjs
 *   - tests/helpers/r04b1-restore-demo.cjs
 *   - tests/helpers/r04b2-restore-demo.cjs
 *   - tests/helpers/safe-transaction-metadata-fixture.cjs
 *   - tests/integration/desktop-conflicts.test.cjs
 *   - tests/integration/desktop-project-removal.test.cjs
 *   - tests/integration/desktop-storage-change.test.cjs
 *   - tests/integration/restart-recovery.test.cjs
 *   - tests/performance/r05-delete-managed-files.cjs
 */
"use strict";
const path = require("node:path");
// Every compiler consumer uses this list so test hooks and production builds
// link the same protocol, path checks, and filesystem operations.
function nativeHelperSources(entry = path.resolve(__dirname, "../native/docnest-safe-filesystem.c")) {
  return [entry, ...["protocol.c", "paths.c", "capabilities.c", "operations.c", "test-hooks.c"]
    .map(name => path.join(path.dirname(entry), name))];
}
module.exports = { nativeHelperSources };
