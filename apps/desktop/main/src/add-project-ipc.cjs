/*
 * Purpose: Validates add project renderer requests and returns sanitized snapshots through the desktop IPC boundary.
 * Used by:
 *   - apps/desktop/main/src/main.cjs
 *   - apps/desktop/preload/src/preload.cjs
 *   - tests/integration/desktop-add-project.test.cjs
 *   - tests/integration/desktop-notion-rate-limit.test.cjs
 */
"use strict";

const fs = require("node:fs/promises");
const { NotionReader } = require("../../../../packages/sync-core/src/notion-reader.cjs");
const { createNotionApi } = require("./sync-runtime.cjs");
const {
  ADD_PROJECT_IPC_CHANNELS,
  validateAddProjectCommand,
} = require("../../../../packages/shared-contracts/src/desktop-add-project.cjs");
const {
  SettingsRepository,
} = require("../../../../packages/storage/src/settings-repository.cjs");
const {
  MacOSKeychainCredentialStore,
} = require("../../../../packages/platform-macos/src/macos-keychain-credential-store.cjs");
const {
  createSecurityCommandExecutor,
} = require("../../../../packages/platform-macos/src/security-command-executor.cjs");

const {
  createMirrorFolderName, inspectDestination, rootIdentity: identity,
} = require("../../../../packages/storage/src/project-registration.cjs");

let registered = false;

function parseNotionPageId(notionRootUrl) {
  try {
    const parsed = new URL(notionRootUrl);
    if (parsed.username || parsed.password || parsed.port || /[\\\u0000-\u0020]/.test(notionRootUrl) || parsed.protocol !== "https:"
      || (parsed.hostname !== "notion.so"
        && parsed.hostname !== "www.notion.so"
        && parsed.hostname !== "app.notion.com")) {
      return null;
    }

    const finalSegment = parsed.pathname.split("/").pop();
    if (!finalSegment) return null;
    const match = finalSegment.match(/(?:^|-)([0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i);
    return match === null ? null : identity(match[1]);
  } catch {
    return null;
  }
}

function extractPageTitle(page) {
  if (!page.properties || typeof page.properties !== "object" || Array.isArray(page.properties)) return null;
  const titleProperty = Object.values(page.properties).find((property) => (
    property !== null
    && typeof property === "object"
    && !Array.isArray(property)
    && property.type === "title"
  ));
  if (!titleProperty || !Array.isArray(titleProperty.title)) return null;

  const title = titleProperty.title.map((item) => (
    item !== null && typeof item === "object" && typeof item.plain_text === "string"
      ? item.plain_text
      : ""
  )).join("").trim();
  return title.length > 0 ? title : "Untitled";
}


async function getDestination(mainFolder) {
  if (mainFolder === null) return { status: "missing", path: null };
  try {
    await inspectDestination(mainFolder);
    return { status: "available", path: mainFolder };
  } catch {
    return { status: "unavailable", path: mainFolder };
  }
}

function createAddProjectService({ repository, credentialStore, syncCoordinator, createReader = (token, observer) => new NotionReader({ api: createNotionApi(globalThis.fetch, token, undefined, observer) }) }) {
  let pending = null;
  let phase = "default";
  let notionRootUrl = "";
  let failure = null;
  let resolved = null;
  let validated = null;
  let validationProgress = null;

  function updateProgress(update) {
    if (validationProgress) validationProgress = { ...validationProgress, ...update };
  }

  function setUnavailableRoot(kind = "unavailableRoot") {
    phase = "validationFailure";
    failure = { kind };
    resolved = null;
    validated = null;
    validationProgress = null;
  }

  function setDuplicate(existing) {
    validationProgress = null;
    phase = "validationFailure";
    failure = {
      kind: "duplicate",
      existingProjectTitle: existing.displayTitle,
      existingProjectKey: existing.rootPageId,
    };
    resolved = null;
    validated = null;
  }

  async function getSnapshot() {
    const settings = await repository.load();
    const destination = await getDestination(settings.mainFolder);
    return {
      phase,
      notionRootUrl,
      connection: settings.connection.status,
      destination,
      failure,
      resolved,
      validationProgress: validationProgress ? { ...validationProgress } : null,
    };
  }

  // Reject incomplete or inconsistent input at this boundary, before later operations can mistake
  // it for trusted evidence.
  async function validateRoot(url) {
    validationProgress = {
      stage: "root", waitingUntil: null,
    };
    notionRootUrl = url;
    phase = "default";
    failure = null;
    resolved = null;
    validated = null;
    const pageId = parseNotionPageId(url);
    if (pageId === null) {
      setUnavailableRoot();
      return getSnapshot();
    }

    let token;
    let context;
    try {
      context = await repository.load();
      token = await credentialStore.readToken();
      if (!token || context.connection.status !== "connected") throw new Error("Not connected");
    } catch {
      setUnavailableRoot();
      return getSnapshot();
    }

    let page;
    try {
      const source = createReader(token, {
        onCooldown: milliseconds => updateProgress({
          waitingUntil: milliseconds > 0 ? Date.now() + Math.ceil(milliseconds) : null,
        })
      });
      page = await source.retrievePage(pageId);
      if (page.object !== "page" || page.archived || page.in_trash || typeof page.id !== "string" || identity(page.id) !== identity(pageId)) throw new Error("Unexpected page identity");
    } catch {
      setUnavailableRoot();
      return getSnapshot();
    }
    const pageTitle = extractPageTitle(page);
    if (pageTitle === null) {
      setUnavailableRoot();
      return getSnapshot();
    }

    updateProgress({ stage: "registry" });
    const projects = await repository.listProjects();
    const existing = projects.find((project) => identity(project.rootPageId) === identity(page.id));
    if (existing) {
      setDuplicate(existing);
      return getSnapshot();
    }
    updateProgress({ stage: "destination" });
    const settings = await repository.load();
    let mirrorFolderName;
    let destination;
    try {
      destination = await inspectDestination(settings.mainFolder);
      mirrorFolderName = createMirrorFolderName(pageTitle, page.id, projects, destination.entries);
    } catch {
      setUnavailableRoot("destinationUnavailable");
      return getSnapshot();
    }
    if (settings.mainFolder !== context.mainFolder
      || JSON.stringify(settings.connection) !== JSON.stringify(context.connection)) {
      setUnavailableRoot();
      return getSnapshot();
    }
    validated = {
      rootPageId: page.id, notionRootUrl: url, pageTitle, mirrorFolderName,
      mainFolder: settings.mainFolder, connection: { ...settings.connection }, token, destination,
    };
    phase = "validated";
    failure = null;
    resolved = { pageTitle, mirrorFolderName };
    validationProgress = null;
    return getSnapshot();
  }

  async function registerValidatedProject(url, firstSync) {
    if (phase !== "validated" || validated === null || validated.notionRootUrl !== url) {
      notionRootUrl = url;
      setUnavailableRoot();
      return getSnapshot();
    }
    // Reuse root metadata. Only local context and credentials are rechecked here.
    try {
      if (await credentialStore.readToken() !== validated.token) throw new Error("Connection changed");
    } catch {
      setUnavailableRoot();
      return getSnapshot();
    }
    validationProgress = { stage: "destination", waitingUntil: null };
    const projectKey = validated.rootPageId;
    try {
      if (syncCoordinator.isStorageChanging?.()) throw new Error("Storage is busy");
      const register = () => repository.addProject({
        rootPageId: validated.rootPageId,
        rootPageUrl: validated.notionRootUrl,
        displayTitle: validated.pageTitle,
        relativeMirrorFolder: validated.mirrorFolderName,
        paused: false,
      }, { registration: { mainFolder: validated.mainFolder, connection: validated.connection, destination: validated.destination } });
      if (syncCoordinator.withProjectRegistration) await syncCoordinator.withProjectRegistration(register, projectKey);
      else await register();
    } catch (error) {
      const existing = (await repository.listProjects()).find((project) => identity(project.rootPageId) === identity(projectKey));
      if (existing) setDuplicate(existing);
      else setUnavailableRoot(error.code === "REGISTRATION_CONNECTION_CHANGED" ? "unavailableRoot" : "destinationUnavailable");
      return getSnapshot();
    }
    if (firstSync === "syncNow") {
      // The coordinator records rejection in normal live state; registration stays successful.
      try { Promise.resolve(syncCoordinator.runProject({ projectKey, mode: "full" })).catch(() => { }); }
      catch { /* A registered project is never rolled back for a sync start failure. */ }
    }
    phase = "default";
    notionRootUrl = "";
    failure = null;
    resolved = null;
    validated = null;
    return getSnapshot();
  }

  return {
    getSnapshot,
    perform(input) {
      const command = validateAddProjectCommand(input);
      if (command.type === "chooseDestination") return getSnapshot();
      if (pending) return pending;
      pending = Promise.resolve().then(() => command.type === "validateRoot"
        ? validateRoot(command.notionRootUrl)
        : registerValidatedProject(command.notionRootUrl, command.firstSync))
        .finally(() => { pending = null; validationProgress = null; });
      return pending;
    },
  };
}

function registerAddProjectIpc({ syncCoordinator, credentialStore }) {
  if (registered) return;
  const { app, dialog, ipcMain } = require("electron");
  const repository = new SettingsRepository({ stateDirectory: app.getPath("userData") });
  const service = createAddProjectService({
    repository, syncCoordinator,
    credentialStore: credentialStore ?? new MacOSKeychainCredentialStore({ executor: createSecurityCommandExecutor() })
  });
  registered = true;
  ipcMain.handle(ADD_PROJECT_IPC_CHANNELS.get, service.getSnapshot);
  ipcMain.handle(ADD_PROJECT_IPC_CHANNELS.perform, async (_event, input) => {
    const command = validateAddProjectCommand(input);
    if (command.type !== "chooseDestination") return service.perform(command);
    if ((await repository.load()).mainFolder !== null || syncCoordinator.isStorageChanging()) return service.getSnapshot();
    const result = await dialog.showOpenDialog({ properties: ["openDirectory"] });
    const selectedPath = result.filePaths[0];
    if (!result.canceled && typeof selectedPath === "string" && selectedPath.length > 0) {
      if ((await repository.load()).mainFolder === null && !syncCoordinator.isStorageChanging()) await repository.setMainFolder(await fs.realpath(selectedPath));
    }
    return service.getSnapshot();
  });
}

module.exports = { registerAddProjectIpc, createAddProjectService, createMirrorFolderName };
