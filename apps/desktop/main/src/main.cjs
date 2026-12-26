/*
 * Purpose: Composes privileged desktop services after profile selection, then registers IPC and application lifecycle ownership.
 * Used by:
 *   - apps/desktop/package.json
 *   - tests/integration/desktop-conflicts.test.cjs
 *   - tests/integration/desktop-update-startup.test.cjs
 */
"use strict";

const electron = require("electron");
const { app } = electron;
const { configureLaunchProfile } = require("./launch-profile.cjs");
const profile = configureLaunchProfile({ app });
if (profile.qa) console.info("[SettDoc QA] Verified launch profile:", JSON.stringify(profile));
const { registerAddProjectIpc } = require("./add-project-ipc.cjs");
const { registerDashboardIpc } = require("./dashboard-ipc.cjs");
const { registerProjectDetailsIpc } = require("./project-details-ipc.cjs");
const { registerSettingsIpc } = require("./settings-ipc.cjs");
const { registerSyncIpc } = require("./sync-ipc.cjs");

const { createDesktopSyncCoordinator } = require("./sync-coordinator.cjs");

const { createSyncRuntime } = require("./sync-runtime.cjs");
const { installApplicationLifecycle } = require("./app-lifecycle.cjs");
const lifecycle = installApplicationLifecycle({ electron, qaMode: profile.qa, async initializeServices() {
  const { SettingsRepository } = require("../../../../packages/storage/src/settings-repository.cjs");
  const repository = new SettingsRepository({ stateDirectory: app.getPath("userData") });
  let credentialStore;
  if (profile.qa) {
    // Seed only this fresh profile with an empty mirror root. Automatic work
    // stays paused until the operator explicitly resumes it in Settings.
    await repository.setMainFolder(profile.mirrorRoot);
    await repository.setGlobalPause(true);
    const { MacOSKeychainCredentialStore } = require("../../../../packages/platform-macos/src/macos-keychain-credential-store.cjs");
    const { createSecurityCommandExecutor } = require("../../../../packages/platform-macos/src/security-command-executor.cjs");
    credentialStore = new MacOSKeychainCredentialStore({ executor: createSecurityCommandExecutor(), service: profile.keychainService });
  }
  const runtime = createSyncRuntime({ stateDirectory: app.getPath("userData"), credentialStore, isPackaged: app.isPackaged, resourcesPath: process.resourcesPath });
  const syncCoordinator = createDesktopSyncCoordinator({ stateDirectory: app.getPath("userData"), runtime });

  const { createStorageChangeService } = require("./storage-change.cjs");
  const { dialog } = require("electron");
  const { registerStorageChangeIpc } = require("./storage-change-ipc.cjs");
  const storageChange = createStorageChangeService({
    repository, syncCoordinator,
    createFilesystem: runtime.createMigrationFilesystem,
    pickFolder: async () => {
      const result = await dialog.showOpenDialog({ properties: ["openDirectory"] });
      return result.canceled ? null : result.filePaths[0];
    },
  });
  await storageChange.recoverStartup();
  await syncCoordinator.initialize();
  registerStorageChangeIpc({ service: storageChange });
  const { createUpdateChecker } = require("./update-checker.cjs");
  const updateChecker = createUpdateChecker({ currentVersion: app.getVersion(), openExternal: url => electron.shell.openExternal(url) });
  registerSettingsIpc({ syncCoordinator, storageChange, credentialStore, qaMode: profile.qa, updateChecker });
  updateChecker.start();
  app.once("will-quit", () => updateChecker.stop());
  registerAddProjectIpc({ syncCoordinator, credentialStore });
  registerDashboardIpc({ syncCoordinator, runtime });
  registerProjectDetailsIpc({ syncCoordinator, runtime });
  registerSyncIpc({ syncCoordinator });
  return { coordinator: syncCoordinator, repository };
} });
if (lifecycle) void lifecycle.start();
