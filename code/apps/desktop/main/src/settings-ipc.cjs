"use strict";

const { constants: fsConstants } = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const { app, clipboard, dialog, ipcMain } = require("electron");
const {
  SETTINGS_IPC_CHANNELS,
  validateSettingsCommand,
} = require("../../../../packages/shared-contracts/src/desktop-settings.cjs");
const {
  SettingsRepository,
} = require("../../../../packages/storage/src/settings-repository.cjs");

let registered = false;

async function isWritableDirectory(directoryPath) {
  try {
    const stats = await fs.stat(directoryPath);
    if (!stats.isDirectory()) return false;
    await fs.access(directoryPath, fsConstants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function registerSettingsIpc() {
  if (registered) return;
  registered = true;

  const repository = new SettingsRepository({
    stateDirectory: app.getPath("userData"),
  });

  async function getSnapshot() {
    const settings = await repository.load();
    return {
      mainFolderPath: settings.mainFolder,
      storageAvailable: settings.mainFolder === null
        ? false
        : await isWritableDirectory(settings.mainFolder),
      globallyPaused: settings.globallyPaused,
      startAtLogin: settings.startAtLogin,
      appVersion: app.getVersion(),
    };
  }

  ipcMain.handle(SETTINGS_IPC_CHANNELS.get, () => getSnapshot());
  ipcMain.handle(SETTINGS_IPC_CHANNELS.perform, async (_event, input) => {
    const command = validateSettingsCommand(input);

    switch (command.type) {
      case "setStartAtLogin":
        app.setLoginItemSettings({ openAtLogin: command.enabled });
        await repository.setStartAtLogin(command.enabled);
        break;
      case "setGlobalPause":
        await repository.setGlobalPause(command.paused);
        break;
      case "chooseMainFolder": {
        const result = await dialog.showOpenDialog({
          properties: ["openDirectory"],
        });
        const selectedPath = result.filePaths[0];
        if (!result.canceled && typeof selectedPath === "string" && selectedPath.length > 0) {
          await repository.setMainFolder(path.resolve(selectedPath));
        }
        break;
      }
      case "copyMainFolderPath": {
        const settings = await repository.load();
        if (settings.mainFolder !== null) clipboard.writeText(settings.mainFolder);
        break;
      }
      default:
        break;
    }

    return getSnapshot();
  });
}

module.exports = {
  registerSettingsIpc,
};
