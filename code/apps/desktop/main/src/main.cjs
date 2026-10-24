"use strict";

const { app } = require("electron");
const { registerAddProjectIpc } = require("./add-project-ipc.cjs");
const { registerDashboardIpc } = require("./dashboard-ipc.cjs");
const { registerProjectDetailsIpc } = require("./project-details-ipc.cjs");
const { registerSettingsIpc } = require("./settings-ipc.cjs");
const { registerSyncIpc } = require("./sync-ipc.cjs");

const { createDesktopSyncCoordinator } = require("./sync-coordinator.cjs");

const { createSyncRuntime } = require("./sync-runtime.cjs");
const { registerConflictsIpc } = require("./conflicts-ipc.cjs");
const { installApplicationLifecycle } = require("./app-lifecycle.cjs");
const electron = require("electron");

const lifecycle = installApplicationLifecycle({ electron, async initializeServices() {
  const runtime = createSyncRuntime({ stateDirectory: app.getPath("userData"), isPackaged: app.isPackaged, resourcesPath: process.resourcesPath });
  const syncCoordinator = createDesktopSyncCoordinator({ stateDirectory: app.getPath("userData"), runtime });

  const { createStorageChangeService } = require("./storage-change.cjs");
  const { SettingsRepository } = require("../../../../packages/storage/src/settings-repository.cjs");
  const { dialog } = require("electron");
  const { registerStorageChangeIpc } = require("./storage-change-ipc.cjs");
  const storageChange = createStorageChangeService({
    repository: new SettingsRepository({ stateDirectory: app.getPath("userData") }), syncCoordinator,
    createFilesystem: runtime.createMigrationFilesystem,
    pickFolder: async () => {
      const result = await dialog.showOpenDialog({ properties: ["openDirectory"] });
      return result.canceled ? null : result.filePaths[0];
    },
  });
  await storageChange.recoverStartup();
  await syncCoordinator.initialize();
  registerConflictsIpc({ runtime });
  registerStorageChangeIpc({ service: storageChange });
  registerSettingsIpc({ syncCoordinator, storageChange });
  registerAddProjectIpc({ syncCoordinator });
  registerDashboardIpc({ syncCoordinator, runtime });
  registerProjectDetailsIpc({ syncCoordinator, runtime });
  registerSyncIpc({ syncCoordinator });
  return { coordinator: syncCoordinator, repository: new SettingsRepository({ stateDirectory: app.getPath("userData") }) };
} });
if (lifecycle) void lifecycle.start();
