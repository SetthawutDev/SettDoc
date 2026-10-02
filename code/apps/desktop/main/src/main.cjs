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
  registerSettingsIpc({ syncCoordinator });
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
