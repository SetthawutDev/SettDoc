"use strict";

const { constants: fsConstants } = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const { app, dialog, ipcMain } = require("electron");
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

async function readNotionPage(pageId, token) {
  try {
    const response = await globalThis.fetch(`https://api.notion.com/v1/pages/${pageId}`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        "Notion-Version": "2026-03-11",
      },
    });
    if (!response.ok) return null;

    const body = await response.json();
    if (body === null || typeof body !== "object" || Array.isArray(body)
      || body.object !== "page"
      || typeof body.id !== "string" || body.id.length === 0
      || body.properties === null
      || typeof body.properties !== "object"
      || Array.isArray(body.properties)) {
      return null;
    }
    return body;
  } catch {
    return null;
  }
}

function extractPageTitle(page) {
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

function createMirrorFolderName(pageTitle, rootPageId, projects) {
  const normalizedTitle = pageTitle.normalize("NFC")
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f-\u009f]/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[.\s-]+|[.\s-]+$/g, "")
    .toLowerCase();
  const fallbackId = rootPageId.replace(/[^a-z0-9]/gi, "").slice(0, 8).toLowerCase();
  const base = normalizedTitle || `project-${fallbackId}`;
  const existingFolders = new Set(
    projects.map((project) => project.relativeMirrorFolder.toLowerCase()),
  );

  let candidate = base;
  let suffix = 2;
  while (existingFolders.has(candidate.toLowerCase())) {
    candidate = `${base}-${suffix}`;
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

function registerAddProjectIpc() {
  if (registered) return;
  registered = true;

  const repository = new SettingsRepository({
    stateDirectory: app.getPath("userData"),
  });
  const credentialStore = new MacOSKeychainCredentialStore({
    executor: createSecurityCommandExecutor(),
  });
  let phase = "default";
  let notionRootUrl = "";
  let failure = null;
  let resolved = null;
  let validated = null;

  function setUnavailableRoot() {
    phase = "validationFailure";
    failure = { kind: "unavailableRoot" };
    resolved = null;
    validated = null;
  }

  function setDuplicate(existing) {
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
    return {
      phase,
      notionRootUrl,
      connection: settings.connection.status,
      destination: await getDestination(settings.mainFolder),
      failure,
      resolved,
    };
  }

  async function validateRoot(url) {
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

    const page = await readNotionPage(pageId, token);
    if (page === null) {
      setUnavailableRoot();
      return getSnapshot();
    }
    const pageTitle = extractPageTitle(page);
    if (pageTitle === null) {
      setUnavailableRoot();
      return getSnapshot();
    }

    const projects = await repository.listProjects();
    const existing = projects.find((project) => project.rootPageId === page.id);
    if (existing) {
      setDuplicate(existing);
      return getSnapshot();
    }

    const mirrorFolderName = createMirrorFolderName(pageTitle, page.id, projects);
    validated = {
      rootPageId: page.id,
      notionRootUrl: url,
      pageTitle,
      mirrorFolderName,
    };
    phase = "validated";
    failure = null;
    resolved = { pageTitle, mirrorFolderName };
    return getSnapshot();
  }

  async function registerValidatedProject(url) {
    if (phase !== "validated" || validated === null || validated.notionRootUrl !== url) {
      const error = new Error("The Notion root has not been validated.");
      error.code = "ROOT_NOT_VALIDATED";
      throw error;
    }

    const projects = await repository.listProjects();
    const existing = projects.find((project) => project.rootPageId === validated.rootPageId);
    if (existing) {
      setDuplicate(existing);
      return getSnapshot();
    }

    await repository.addProject({
      rootPageId: validated.rootPageId,
      rootPageUrl: validated.notionRootUrl,
      displayTitle: validated.pageTitle,
      relativeMirrorFolder: validated.mirrorFolderName,
      paused: false,
    });
    phase = "default";
    notionRootUrl = "";
    failure = null;
    resolved = null;
    validated = null;
    return getSnapshot();
  }

  ipcMain.handle(ADD_PROJECT_IPC_CHANNELS.get, () => getSnapshot());
  ipcMain.handle(ADD_PROJECT_IPC_CHANNELS.perform, async (_event, input) => {
    const command = validateAddProjectCommand(input);

    switch (command.type) {
      case "validateRoot":
        return validateRoot(command.notionRootUrl);
      case "chooseDestination": {
        const result = await dialog.showOpenDialog({
          properties: ["openDirectory"],
        });
        const selectedPath = result.filePaths[0];
        if (!result.canceled && typeof selectedPath === "string" && selectedPath.length > 0) {
          await repository.setMainFolder(path.resolve(selectedPath));
        }
        return getSnapshot();
      }
      case "registerValidatedProject":
        return registerValidatedProject(command.notionRootUrl);
      default:
        return getSnapshot();
    }
  });
}

module.exports = {
  registerAddProjectIpc,
};
