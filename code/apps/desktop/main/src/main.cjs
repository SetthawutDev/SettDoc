"use strict";

const path = require("node:path");
const { app, BrowserWindow } = require("electron");
const { registerAddProjectIpc } = require("./add-project-ipc.cjs");
const { registerDashboardIpc } = require("./dashboard-ipc.cjs");
const { registerProjectDetailsIpc } = require("./project-details-ipc.cjs");
const { registerSettingsIpc } = require("./settings-ipc.cjs");
const { registerSyncIpc } = require("./sync-ipc.cjs");

const { createDesktopSyncCoordinator } = require("./sync-coordinator.cjs");

const { createSyncRuntime } = require("./sync-runtime.cjs");
const { registerConflictsIpc } = require("./conflicts-ipc.cjs");
let syncCoordinator;

function createMainWindow() {
  const mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    webPreferences: {
      preload: path.join(__dirname, "../../preload/src/preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const rendererUrl = process.env.DOCNEST_RENDERER_URL;

  if (rendererUrl) {
    mainWindow.loadURL(rendererUrl);
  } else {
    mainWindow.loadFile(path.join(__dirname, "../../renderer/dist/index.html"));
  }
}

app.whenReady().then(async () => {
  const runtime = createSyncRuntime({ stateDirectory: app.getPath("userData") });
  syncCoordinator = createDesktopSyncCoordinator({ stateDirectory: app.getPath("userData"), runtime });
  registerConflictsIpc({ runtime });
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
  registerStorageChangeIpc({ service: storageChange });
  registerSettingsIpc({ syncCoordinator, storageChange });
  registerAddProjectIpc({ syncCoordinator });
  registerDashboardIpc({ syncCoordinator, runtime });
  registerProjectDetailsIpc({ syncCoordinator, runtime });
  registerSyncIpc({ syncCoordinator });
  await syncCoordinator.start();
  createMainWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on("before-quit", () => {
  syncCoordinator?.stop();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
