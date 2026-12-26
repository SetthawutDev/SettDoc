/*
 * Purpose: Validates project details renderer requests and returns sanitized snapshots through the desktop IPC boundary.
 * Used by:
 *   - apps/desktop/main/src/main.cjs
 *   - apps/desktop/preload/src/preload.cjs
 *   - tests/integration/desktop-project-removal.test.cjs
 */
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

function isInside(rootPath, targetPath) {
  const relative = path.relative(rootPath, targetPath);
  return relative.length > 0 && relative !== ".."
    && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function statWithoutSymlinks(targetPath) {
  const absolute = path.resolve(targetPath);
  let current = path.parse(absolute).root;
  let stats;
  for (const part of absolute.slice(current.length).split(path.sep)) {
    current = path.join(current, part);
    try {
      stats = await fs.lstat(current);
    } catch (error) {
      if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return null;
      throw error;
    }
    if (stats.isSymbolicLink()) return null;
  }
  return stats;
}

async function readMirrorTree(rootPath, nodeKey = "") {
  const directory = path.join(rootPath, nodeKey);
  const stats = await statWithoutSymlinks(directory);
  if (!stats?.isDirectory()) return [];
  let entries;
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return [];
    throw error;
  }
  entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  const tree = [];
  for (const entry of entries) {
    if (entry.name === ".docnest" || entry.isSymbolicLink()) continue;
    const key = nodeKey ? `${nodeKey}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      const children = await readMirrorTree(rootPath, key);
      if (children.length > 0) {
        tree.push({ key, name: entry.name, kind: "folder", children });
      }
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      const fileStats = await statWithoutSymlinks(path.join(rootPath, key));
      if (fileStats?.isFile()) tree.push({ key, name: entry.name, kind: "markdown" });
    }
  }
  return tree;
}

function resolveProjectRoot(project, settings) {
  if (settings.mainFolder === null) return null;
  const rootPath = path.join(settings.mainFolder, project.relativeMirrorFolder);
  if (!isInside(path.resolve(settings.mainFolder), path.resolve(rootPath))) {
    throw new Error("The project mirror root is unsafe.");
  }
  return rootPath;
}

function registerProjectDetailsIpc({ syncCoordinator, runtime } = {}) {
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
    const rootPath = resolveProjectRoot(project, settings);
    const tree = rootPath === null ? [] : await readMirrorTree(rootPath);

    return {
      tree,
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
        case "removeProjectKeepLocal":
        case "removeProjectDeleteManaged": {
          try {
            if (!syncCoordinator?.withProjectRemoval) throw new Error("Project removal is unavailable.");
            return await syncCoordinator.withProjectRemoval(normalizedProjectKey, async () => {
              await getProjectAndSettings(normalizedProjectKey);
              if (command.type === "removeProjectDeleteManaged") {
                const result = await runtime.cleanupProject(normalizedProjectKey);
                if (result.status !== "cleaned") throw new Error("Project cleanup is incomplete.");
              }
              await repository.removeProject(normalizedProjectKey);
              return { status: "removed", localFiles: command.type === "removeProjectKeepLocal" ? "kept" : "deletedManaged" };
            });
          } catch {
            return { status: "failed" };
          }
        }
        case "setProjectPause":
          if (syncCoordinator) {
            await syncCoordinator.setProjectAutomaticPaused(normalizedProjectKey, command.paused);
          } else {
            await repository.setProjectPause(normalizedProjectKey, command.paused);
          }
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
        case "revealProjectFile": {
          const { project, settings } = await getProjectAndSettings(normalizedProjectKey);
          const rootPath = resolveProjectRoot(project, settings);
          if (rootPath === null) throw new Error("The project mirror is unavailable.");
          const targetPath = path.resolve(rootPath, command.nodeKey);
          if (!isInside(path.resolve(rootPath), targetPath)) {
            throw new Error("The project file path is unsafe.");
          }
          const stats = await statWithoutSymlinks(targetPath);
          if (!stats?.isFile()) throw new Error("The project file is unavailable.");
          shell.showItemInFolder(targetPath);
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
