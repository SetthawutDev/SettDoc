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
const {
  MacOSKeychainCredentialStore,
} = require("../../../../packages/platform-macos/src/macos-keychain-credential-store.cjs");
const {
  createSecurityCommandExecutor,
} = require("../../../../packages/platform-macos/src/security-command-executor.cjs");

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

async function validateNotionConnection(token) {
  try {
    const response = await globalThis.fetch("https://api.notion.com/v1/users/me", {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        "Notion-Version": "2026-03-11",
      },
    });
    if (!response.ok) return { ok: false };

    const body = await response.json();
    if (body === null || typeof body !== "object" || Array.isArray(body)
      || body.type !== "bot"
      || body.bot === null || typeof body.bot !== "object" || Array.isArray(body.bot)
      || typeof body.bot.workspace_id !== "string"
      || body.bot.workspace_id.length === 0) {
      return { ok: false };
    }

    return {
      ok: true,
      workspaceId: body.bot.workspace_id,
      workspaceName: typeof body.bot.workspace_name === "string"
        ? body.bot.workspace_name
        : null,
    };
  } catch {
    return { ok: false };
  }
}

function registerSettingsIpc({ syncCoordinator } = {}) {
  if (registered) return;
  registered = true;

  const repository = new SettingsRepository({
    stateDirectory: app.getPath("userData"),
  });
  const credentialStore = new MacOSKeychainCredentialStore({
    executor: createSecurityCommandExecutor(),
  });
  let workspaceName = null;
  let connectionValidation = "idle";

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
      connectionStatus: settings.connection.status,
      workspaceName,
      connectionValidation,
    };
  }

  ipcMain.handle(SETTINGS_IPC_CHANNELS.get, () => getSnapshot());
  ipcMain.handle(SETTINGS_IPC_CHANNELS.perform, async (_event, input) => {
    const command = validateSettingsCommand(input);

    switch (command.type) {
      case "validateNotionToken": {
        const validation = await validateNotionConnection(command.token);
        if (validation.ok === false) {
          connectionValidation = "invalidReplacement";
          break;
        }
        await credentialStore.storeToken(command.token);
        await repository.setConnectionMetadata({
          status: "connected",
          workspaceId: validation.workspaceId,
        });
        workspaceName = validation.workspaceName;
        connectionValidation = "idle";
        break;
      }
      case "setStartAtLogin":
        app.setLoginItemSettings({ openAtLogin: command.enabled });
        await repository.setStartAtLogin(command.enabled);
        break;
      case "setGlobalPause":
        if (syncCoordinator) {
          await syncCoordinator.setGlobalAutomaticPaused(command.paused);
        } else {
          await repository.setGlobalPause(command.paused);
        }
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
