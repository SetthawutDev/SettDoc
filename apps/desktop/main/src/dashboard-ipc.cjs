/*
 * Purpose: Validates dashboard renderer requests and returns sanitized snapshots through the desktop IPC boundary.
 * Used by:
 *   - apps/desktop/main/src/main.cjs
 *   - apps/desktop/preload/src/preload.cjs
 *   - tests/integration/desktop-sync-schedule.test.cjs
 */
"use strict";

const { constants: fsConstants } = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const { SYNC_SCHEDULE_IPC_CHANNEL } = require("../../../../packages/shared-contracts/src/desktop-sync-schedule.cjs");
const { app, clipboard, ipcMain, shell } = require("electron");
const {
  DASHBOARD_IPC_CHANNELS,
  validateDashboardCommand,
} = require("../../../../packages/shared-contracts/src/desktop-dashboard.cjs");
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

function registerDashboardIpc({ syncCoordinator, runtime } = {}) {
  if (registered) return;
  registered = true;

  const repository = new SettingsRepository({
    stateDirectory: app.getPath("userData"),
  });

  async function getSnapshot() {
    const settings = await repository.load();
    const storageAvailable = settings.mainFolder !== null
      && await isWritableDirectory(settings.mainFolder);

    const projects = await Promise.all(settings.projects.map(async (project) => ({
      projectKey: project.rootPageId,
      title: project.displayTitle,
      localPath: settings.mainFolder === null
        ? null
        : path.join(settings.mainFolder, project.relativeMirrorFolder),
      paused: project.paused,
    })));

    return {
      connection: settings.connection.status,
      background: settings.globallyPaused ? "paused" : "running",
      storage: storageAvailable ? "available" : "unavailable",
      projects: projects.sort((left, right) => left.title.localeCompare(right.title)),
    };
  }

  async function getProjectPath(projectKey) {
    const project = await repository.getProject(projectKey);
    if (project === null) return null;

    const settings = await repository.load();
    if (settings.mainFolder === null) return null;
    return path.join(settings.mainFolder, project.relativeMirrorFolder);
  }

  ipcMain.handle(DASHBOARD_IPC_CHANNELS.get, () => getSnapshot());
  ipcMain.handle(SYNC_SCHEDULE_IPC_CHANNEL, async () => {
    const settings = await repository.load();
    if (settings.connection.status !== "connected" || settings.mainFolder === null
      || !await isWritableDirectory(settings.mainFolder) || !syncCoordinator) return null;
    return syncCoordinator.getScheduleSnapshot();
  });
  ipcMain.handle(DASHBOARD_IPC_CHANNELS.perform, async (_event, input) => {
    const command = validateDashboardCommand(input);

    switch (command.type) {
      case "setProjectPause":
        if (syncCoordinator) {
          await syncCoordinator.setProjectAutomaticPaused(command.projectKey, command.paused);
        } else {
          await repository.setProjectPause(command.projectKey, command.paused);
        }
        break;
      case "copyProjectPath": {
        const projectPath = await getProjectPath(command.projectKey);
        if (projectPath !== null) clipboard.writeText(projectPath);
        break;
      }
      case "openProjectFolder": {
        const projectPath = await getProjectPath(command.projectKey);
        if (projectPath !== null) await shell.openPath(projectPath);
        break;
      }
      default:
        break;
    }

    return getSnapshot();
  });
}

module.exports = {
  registerDashboardIpc,
};
