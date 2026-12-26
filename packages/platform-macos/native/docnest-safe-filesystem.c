/*
 * Purpose: Validates native command arguments and dispatches the stable filesystem helper protocol.
 * Used by:
 *   - apps/desktop/main/src/sync-runtime.cjs
 *   - packages/platform-macos/src/native-helper-sources.cjs
 *   - packages/platform-macos/src/safe-filesystem-command-executor.cjs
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
 */
#include "internal.h"

int main(int argc, char *argv[]) {
    if (argc < 2) {
        return invalid_request("request");
    }
    if (strcmp(argv[1], "remove-empty-directory") == 0) {
        if (argc != 4) return invalid_request("remove_empty_directory");
        return operation_remove_empty_directory(argv[2], argv[3]);
    }
    if (strcmp(argv[1], "capability") == 0) {
        if (argc != 3) {
            return invalid_request("capability_check");
        }
        return operation_capability_check(argv[2]);
    }
    if (strcmp(argv[1], "inspect") == 0) {
        if (argc != 4) {
            return invalid_request("inspect");
        }
        return operation_inspect(argv[2], argv[3]);
    }
    if (strcmp(argv[1], "publish-exclusive") == 0) {
        if (argc != 5 && argc != 11) {
            return invalid_request("publish_exclusive");
        }
        return operation_mutate(
            "publish_exclusive",
            argv[2],
            argv[3],
            argv[4],
            RENAME_EXCL,
            false,
            argc == 11 ? &argv[5] : NULL
        );
    }
    if (strcmp(argv[1], "exchange") == 0) {
        if (argc != 5 && argc != 11) {
            return invalid_request("exchange_entries");
        }
        return operation_mutate(
            "exchange_entries",
            argv[2],
            argv[3],
            argv[4],
            RENAME_SWAP,
            true,
            argc == 11 ? &argv[5] : NULL
        );
    }
    if (strcmp(argv[1], "move-exclusive") == 0) {
        if (argc != 5 && argc != 11) {
            return invalid_request("move_exclusive");
        }
        return operation_mutate(
            "move_exclusive",
            argv[2],
            argv[3],
            argv[4],
            RENAME_EXCL,
            false,
            argc == 11 ? &argv[5] : NULL
        );
    }
    return invalid_request("request");
}
