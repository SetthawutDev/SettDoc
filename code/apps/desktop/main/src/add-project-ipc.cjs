"use strict";

const { constants: fsConstants } = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const { NotionReader } = require("../../../../packages/sync-core/src/notion-reader.cjs");
const { NotionHierarchyDiscovery } = require("../../../../packages/sync-core/src/notion-hierarchy-discovery.cjs");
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

let registered = false;

function parseNotionPageId(notionRootUrl) {
  try {
    const parsed = new URL(notionRootUrl);
    if (parsed.protocol !== "https:"
      || (parsed.hostname !== "notion.so"
        && parsed.hostname !== "www.notion.so"
        && parsed.hostname !== "app.notion.com")) {
      return null;
    }

    const finalSegment = parsed.pathname.split("/").pop();
    if (!finalSegment) return null;
    const match = finalSegment.match(/([0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i);
    return match === null ? null : match[1];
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

function createMirrorFolderName(pageTitle, rootPageId, projects, entries = []) {
  const normalizedTitle = pageTitle.normalize("NFC")
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f-\u009f]/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[.\s-]+|[.\s-]+$/g, "")
    .toLowerCase();
  const fallbackId = rootPageId.replace(/[^a-z0-9]/gi, "").slice(0, 8).toLowerCase();
  const base = normalizedTitle || `project-${fallbackId}`;
  const existingFolders = new Set(
    [...projects.map((project) => project.relativeMirrorFolder), ...entries].map((name) => name.normalize("NFC").toLowerCase()),
  );

  let candidate = `${base}_notion-mirror`;
  let suffix = 2;
  while (existingFolders.has(candidate.toLowerCase())) {
    candidate = `${base}-${suffix}_notion-mirror`;
    suffix += 1;
  }
  return candidate;
}

async function getDestination(mainFolder) {
  if (mainFolder === null) {
    return { status: "missing", path: null };
  }

  let available = false;
  try {
    const stats = await fs.stat(mainFolder);
    if (stats.isDirectory()) {
      await fs.access(mainFolder, fsConstants.W_OK);
      available = true;
    }
  } catch {
    available = false;
  }
  return {
    status: available ? "available" : "unavailable",
    path: mainFolder,
  };
}

function createAddProjectService({ repository, credentialStore, syncCoordinator, createReader = (token, observer) => new NotionReader({ api: createNotionApi(globalThis.fetch, token, undefined, observer) }) }) {
  let pending = null;
  let phase = "default";
  let notionRootUrl = "";
  let failure = null;
  let resolved = null;
  let validated = null;
  let validationProgress = null;
  const checkedPages = new Set();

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

  function setDuplicate(existing, kind = "duplicate") {
    validationProgress = null;
    phase = "validationFailure";
    failure = {
      kind,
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

  async function validateRoot(url, retry = true) {
    if (retry) checkedPages.clear();
    validationProgress = {
      stage: "root", startedAt: validationProgress?.startedAt ?? Date.now(),
      pagesChecked: checkedPages.size, blocksChecked: validationProgress?.blocksChecked ?? 0,
      currentPageTitle: null, projectsChecked: 0, totalProjects: 0, waitingUntil: null,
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
    try {
      token = await credentialStore.readToken();
    } catch {
      setUnavailableRoot();
      return getSnapshot();
    }

    let page;
    let reader;
    try {
      const source = createReader(token, { onCooldown: milliseconds => updateProgress({
        waitingUntil: milliseconds > 0 ? Date.now() + Math.ceil(milliseconds) : null,
      }) });
      reader = {
        async retrievePage(...args) {
          const result = await source.retrievePage(...args);
          if (typeof result?.id === "string") checkedPages.add(identity(result.id));
          updateProgress({ pagesChecked: checkedPages.size,
            currentPageTitle: result ? extractPageTitle(result) : null });
          return result;
        },
        async *iterateBlockChildren(...args) {
          for await (const block of source.iterateBlockChildren(...args)) {
            updateProgress({ blocksChecked: validationProgress.blocksChecked + 1 });
            yield block;
          }
        },
      };
      page = await reader.retrievePage(pageId);
      if (page.object !== "page" || identity(page.id) !== identity(pageId)) throw new Error("Unexpected page identity");
    } catch {
      setUnavailableRoot();
      return getSnapshot();
    }
    const pageTitle = extractPageTitle(page);
    if (pageTitle === null) {
      setUnavailableRoot();
      return getSnapshot();
    }

    const projects = await repository.listProjects();
    updateProgress({ totalProjects: projects.length });
    const existing = projects.find((project) => identity(project.rootPageId) === identity(page.id));
    if (existing) {
      setDuplicate(existing);
      return getSnapshot();
    }
    try {
      const discovery = new NotionHierarchyDiscovery({ reader: {
        retrievePage: (...args) => reader.retrievePage(...args),
        async *iterateBlockChildren(...args) {
          for await (const block of reader.iterateBlockChildren(...args)) {
            // Discovery does not traverse databases. Their contents cannot establish independence.
            if (block.type === "child_database") throw new Error("Unsupported hierarchy boundary");
            yield block;
          }
        },
      } });
      // Discover complete trees in memory only; incomplete reads cannot prove independence.
      if (projects.length > 0) {
        updateProgress({ stage: "hierarchy" });
        const candidate = await discovery.discover(page.id);
        for (const project of projects) {
          updateProgress({ stage: "overlap", currentPageTitle: project.displayTitle });
          if (candidate.nodes.some((node) => identity(node.pageId) === identity(project.rootPageId))) {
            setDuplicate(project, "overlap");
            return getSnapshot();
          }
          const configured = await discovery.discover(project.rootPageId);
          if (configured.nodes.some((node) => identity(node.pageId) === identity(page.id))) {
            setDuplicate(project, "overlap");
            return getSnapshot();
          }
          if (!candidate.complete || !configured.complete) throw new Error("Incomplete hierarchy");
          updateProgress({ projectsChecked: validationProgress.projectsChecked + 1 });
        }
      }
    } catch {
      setUnavailableRoot();
      return getSnapshot();
    }
    updateProgress({ stage: "destination", currentPageTitle: pageTitle });
    const settings = await repository.load();
    if ((await getDestination(settings.mainFolder)).status !== "available") {
      setUnavailableRoot("destinationUnavailable");
      return getSnapshot();
    }
    let mirrorFolderName;
    try {
      mirrorFolderName = createMirrorFolderName(pageTitle, page.id, projects, await fs.readdir(settings.mainFolder));
    } catch {
      setUnavailableRoot("destinationUnavailable");
      return getSnapshot();
    }
    const latest = await repository.load();
    const configuredRoots = (items) => items.map((project) => identity(project.rootPageId)).sort().join(",");
    if (latest.mainFolder !== settings.mainFolder || configuredRoots(latest.projects) !== configuredRoots(projects)) {
      if (retry) return validateRoot(url, false);
      setUnavailableRoot();
      return getSnapshot();
    }
    validated = {
      rootPageId: page.id,
      notionRootUrl: url,
      pageTitle,
      mirrorFolderName,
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
    const expectedRoot = validated.rootPageId;
    const refreshed = await validateRoot(url);
    if (refreshed.destination.status !== "available") {
      setUnavailableRoot("destinationUnavailable");
      return getSnapshot();
    }
    if (phase !== "validated" || identity(validated.rootPageId) !== identity(expectedRoot)) {
      if (phase === "validated") setUnavailableRoot();
      return getSnapshot();
    }
    const projectKey = validated.rootPageId;
    try {
      if (syncCoordinator.isStorageChanging?.()) throw new Error("Storage is busy");
      const register = () => repository.addProject({
        rootPageId: validated.rootPageId,
        rootPageUrl: validated.notionRootUrl,
        displayTitle: validated.pageTitle,
        relativeMirrorFolder: validated.mirrorFolderName,
        paused: false,
      });
      if (syncCoordinator.withProjectRegistration) await syncCoordinator.withProjectRegistration(register, projectKey);
      else await register();
    } catch {
      const existing = (await repository.listProjects()).find((project) => identity(project.rootPageId) === identity(projectKey));
      if (existing) setDuplicate(existing);
      else setUnavailableRoot("destinationUnavailable");
      return getSnapshot();
    }
    if (firstSync === "syncNow") {
      // The coordinator records rejection in normal live state; registration stays successful.
      try { Promise.resolve(syncCoordinator.runProject({ projectKey, mode: "full" })).catch(() => {}); }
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

function identity(id) { return id.replace(/-/g, "").toLowerCase(); }

function registerAddProjectIpc({ syncCoordinator }) {
  if (registered) return;
  const { app, dialog, ipcMain } = require("electron");
  const repository = new SettingsRepository({ stateDirectory: app.getPath("userData") });
  const service = createAddProjectService({ repository, syncCoordinator,
    credentialStore: new MacOSKeychainCredentialStore({ executor: createSecurityCommandExecutor() }) });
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
