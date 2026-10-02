"use strict";

const { constants: fsConstants } = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const { app, clipboard, ipcMain, shell } = require("electron");
const {
  PROJECT_DETAILS_IPC_CHANNELS,
  validateProjectDetailsCommand,
} = require("../../../../packages/shared-contracts/src/desktop-project-details.cjs");
const {
  SettingsRepository,
} = require("../../../../packages/storage/src/settings-repository.cjs");

let registered = false;

function validateProjectKey(projectKey) {
  if (typeof projectKey !== "string" || projectKey.length === 0) {
    throw new TypeError("projectKey must be a non-empty string.");
  }
  return projectKey;
}

function projectNotFound() {
  const error = new Error("The project is not registered.");
  error.code = "PROJECT_NOT_FOUND";
  return error;
}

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

function registerProjectDetailsIpc() {
  if (registered) return;
  registered = true;

  const repository = new SettingsRepository({
    stateDirectory: app.getPath("userData"),
  });

  async function getProjectAndSettings(projectKey) {
    const normalizedProjectKey = validateProjectKey(projectKey);
    const project = await repository.getProject(normalizedProjectKey);
    if (project === null) throw projectNotFound();
    const settings = await repository.load();
    return { project, settings };
  }

  async function getSnapshot(projectKey) {
    const { project, settings } = await getProjectAndSettings(projectKey);
    const storageAvailable = settings.mainFolder !== null
      && await isWritableDirectory(settings.mainFolder);

    return {
      projectKey: project.rootPageId,
      title: project.displayTitle,
      notionRootUrl: project.rootPageUrl,
      localPath: settings.mainFolder === null
        ? null
        : path.join(settings.mainFolder, project.relativeMirrorFolder),
      paused: project.paused,
      connection: settings.connection.status,
      background: settings.globallyPaused ? "paused" : "running",
      storage: storageAvailable ? "available" : "unavailable",
    };
  }

  async function getProjectPath(projectKey) {
    const { project, settings } = await getProjectAndSettings(projectKey);
    if (settings.mainFolder === null) return null;
    return path.join(settings.mainFolder, project.relativeMirrorFolder);
  }

  ipcMain.handle(PROJECT_DETAILS_IPC_CHANNELS.get, (_event, projectKey) => (
    getSnapshot(projectKey)
  ));
  ipcMain.handle(
    PROJECT_DETAILS_IPC_CHANNELS.perform,
    async (_event, projectKey, input) => {
      const normalizedProjectKey = validateProjectKey(projectKey);
      const command = validateProjectDetailsCommand(input);

      switch (command.type) {
        case "setProjectPause":
          await repository.setProjectPause(normalizedProjectKey, command.paused);
          break;
        case "copyProjectPath": {
          const projectPath = await getProjectPath(normalizedProjectKey);
          if (projectPath !== null) clipboard.writeText(projectPath);
          break;
        }
        case "openProjectFolder": {
          const projectPath = await getProjectPath(normalizedProjectKey);
          if (projectPath !== null) await shell.openPath(projectPath);
          break;
        }
        default:
          break;
      }

      return getSnapshot(normalizedProjectKey);
    },
  );
}

module.exports = {
  registerProjectDetailsIpc,
};
