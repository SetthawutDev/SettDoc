/*
 * Purpose: Provides controlled migration crash fixtures so safety tests do not depend on private projects or credentials.
 * Used by:
 *   No direct maintained consumer identified.
 */
"use strict";
// A subprocess exits at real production crash windows; no catch/finally rollback.
const path = require("node:path");
const { SettingsRepository } = require("../../packages/storage/src/settings-repository.cjs");
const { createStorageChangeService } = require("../../apps/desktop/main/src/storage-change.cjs");
const { MacOSSafeFilesystem } = require("../../packages/platform-macos/src/safe-filesystem.cjs");
const { createSafeFilesystemCommandExecutor } = require("../../packages/platform-macos/src/safe-filesystem-command-executor.cjs");
(async () => {
  const [root, helper, window] = process.argv.slice(2);
  const repository = new SettingsRepository({ stateDirectory: path.join(root, "state") });
  const commit = repository.setMainFolder.bind(repository);
  repository.setMainFolder = async (destination) => {
    if (window === "before-commit") process.exit(77);
    await commit(destination);
    if (window === "after-commit") process.exit(77);
  };
  let moves = 0;
  const service = createStorageChangeService({ repository,
    syncCoordinator: { withStorageChange: (operation) => operation(), runProject: async () => {} },
    pickFolder: async () => path.join(root, "new"),
    createFilesystem: async (rootPath) => {
      const native = new MacOSSafeFilesystem({ rootPath, helperExecutable: helper, executor: createSafeFilesystemCommandExecutor(helper) });
      return { async moveExclusive(from, to) {
        if (window === "before-first") process.exit(77);
        await native.moveExclusive(from, to);
        if (++moves === Number(window)) process.exit(77);
      } };
    },
  });
  await service.perform({ type: "selectCandidate" });
  await service.perform({ type: "moveExistingMirrors" });
  throw new Error("Crash window not reached");
})().catch((error) => { console.error(error.message); process.exit(1); });
