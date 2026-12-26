/*
 * Purpose: Validates settings renderer requests and returns sanitized snapshots through the desktop IPC boundary.
 * Used by:
 *   - apps/desktop/main/src/main.cjs
 *   - apps/desktop/preload/src/preload.cjs
 *   - tests/integration/desktop-start-at-login.test.cjs
 *   - tests/integration/desktop-storage-change.test.cjs
 *   - tests/integration/desktop-sync-schedule.test.cjs
 *   - tests/integration/desktop-update-checker.test.cjs
 */
"use strict";

const { constants: fsConstants } = require("node:fs");
const fs = require("node:fs/promises");
const { createNotionRequest } = require("./sync-runtime.cjs");
const { app, clipboard, ipcMain, BrowserWindow } = require("electron");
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
    const request = createNotionRequest(globalThis.fetch, token);
    const body = await request("https://api.notion.com/v1/users/me");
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

function registerSettingsIpc({ syncCoordinator, storageChange, credentialStore, qaMode = false, updateChecker } = {}) {
  if (registered) return;
  registered = true;

  const repository = new SettingsRepository({
    stateDirectory: app.getPath("userData"),
  });
  const tokenStore = credentialStore ?? new MacOSKeychainCredentialStore({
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
      updates: updateChecker?.getSnapshot() ?? { status: "notChecked", currentVersion: app.getVersion(), downloadAvailable: false },
      connectionStatus: settings.connection.status,
      workspaceName,
      connectionValidation,
    };
  }

  updateChecker?.subscribe(updates => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.webContents.isDestroyed()) window.webContents.send(SETTINGS_IPC_CHANNELS.updatesChanged, updates);
    }
  });
  ipcMain.handle(SETTINGS_IPC_CHANNELS.get, () => getSnapshot());
  ipcMain.handle(SETTINGS_IPC_CHANNELS.perform, async (event, input) => {
    const command = validateSettingsCommand(input);

    if (["checkForUpdates", "downloadUpdate", "openReleaseNotes"].includes(command.type)) {
      if (!event?.sender || !BrowserWindow.fromWebContents(event.sender)
        || event.senderFrame !== event.sender.mainFrame) throw new Error("Unavailable settings surface.");
      if (!updateChecker) throw new Error("Update checker unavailable.");
      if (command.type === "checkForUpdates") await updateChecker.check();
      else await updateChecker.openRelease({ download: command.type === "downloadUpdate" });
      return getSnapshot();
    }
    switch (command.type) {
      case "validateNotionToken": {
        const validation = await validateNotionConnection(command.token);
        if (validation.ok === false) {
          connectionValidation = "invalidReplacement";
          break;
        }
        await tokenStore.storeToken(command.token);
        await repository.setConnectionMetadata({
          status: "connected",
          workspaceId: validation.workspaceId,
        });
        workspaceName = validation.workspaceName;
        connectionValidation = "idle";
        break;
      }
      case "setStartAtLogin":
        if (qaMode) throw new Error("Start at Login is unavailable in QA mode.");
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
        if (storageChange) await storageChange.perform({ type: "selectCandidate" });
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
