/*
 * Purpose: Validates and atomically persists application settings and project registration; credentials stay outside this store.
 * Used by:
 *   - apps/desktop/main/src/add-project-ipc.cjs
 *   - apps/desktop/main/src/dashboard-ipc.cjs
 *   - apps/desktop/main/src/main.cjs
 *   - apps/desktop/main/src/project-details-ipc.cjs
 *   - apps/desktop/main/src/settings-ipc.cjs
 *   - apps/desktop/main/src/sync-coordinator.cjs
 *   - apps/desktop/main/src/sync-runtime.cjs
 *   - apps/desktop/packaging/upgrade.cjs
 *   - packages/storage/src/read-only-project-storage.cjs
 *   - packages/storage/src/settings-pause-state-provider.cjs
 *   - tests/engine/keyword-search.test.cjs
 *   - tests/engine/page-retrieval.test.cjs
 *   - tests/engine/project-catalog.test.cjs
 *   - tests/engine/read-only-project-storage.test.cjs
 *   - tests/engine/settings-legacy-compatibility.test.cjs
 *   - tests/engine/settings-project-registry.test.cjs
 *   - tests/engine/storage-destination-availability.test.cjs
 *   - tests/helpers/migration-crash.cjs
 *   - tests/integration/agent-query-cli-packaged.test.cjs
 *   - tests/integration/agent-query-cli.test.cjs
 *   - tests/integration/desktop-add-project.test.cjs
 *   - tests/integration/desktop-project-removal.test.cjs
 *   - tests/integration/desktop-qa-launch.test.cjs
 *   - tests/integration/desktop-start-at-login.test.cjs
 *   - tests/integration/desktop-storage-change.test.cjs
 *   - tests/integration/restart-recovery.test.cjs
 */
const { rootIdentity, folderIdentity, createMirrorFolderName, inspectDestination } = require("./project-registration.cjs");
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const SETTINGS_FILE = "settings.json";
const SETTINGS_SCHEMA_VERSION = 1;
const SETTINGS_KEYS = new Set([
  "schemaVersion",
  "mainFolder",
  "startAtLogin",
  "globallyPaused",
  "connection",
  "projects",
]);
const CONNECTION_KEYS = new Set(["status", "workspaceId"]);
const PROJECT_KEYS = new Set([
  "rootPageId",
  "rootPageUrl",
  "displayTitle",
  "relativeMirrorFolder",
  "paused",
]);
const PROJECT_UPDATE_KEYS = new Set([
  "rootPageUrl",
  "displayTitle",
  "relativeMirrorFolder",
  "paused",
]);
const SECRET_KEY_PATTERN = /(token|secret|credential|authorization|password|api.?key|keychain)/i;
const mutationQueues = new Map();

class SettingsRepositoryError extends Error {
  constructor(code, message, options = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "SettingsRepositoryError";
    this.code = code;
    if (options.operation) this.operation = options.operation;
    if (options.field) this.field = options.field;
    if (options.projectId) this.projectId = options.projectId;
  }
}

function defaultSettings() {
  return {
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    mainFolder: null,
    startAtLogin: false,
    globallyPaused: false,
    connection: {
      status: "disconnected",
      workspaceId: null,
    },
    projects: [],
  };
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasExactKeys(value, allowed) {
  return Object.keys(value).every((key) => allowed.has(key))
    && Object.keys(value).length === allowed.size;
}

function deepCopy(value) {
  return JSON.parse(JSON.stringify(value));
}

function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function snapshot(value) {
  return deepFreeze(deepCopy(value));
}

function invalid(code, message, options) {
  throw new SettingsRepositoryError(code, message, options);
}

function validateIdentity(value, field, operation) {
  if (typeof value !== "string"
    || value.length === 0
    || value.trim() !== value
    || /[\u0000-\u001f\u007f]/.test(value)) {
    invalid("INVALID_SETTINGS", `${field} must be a stable non-empty identity.`, {
      operation,
      field,
    });
  }
  return value;
}

function validateMainFolder(value, operation) {
  if (value === null) return null;
  if (typeof value !== "string"
    || value.length === 0
    || value.trim() !== value
    || /[\u0000-\u001f\u007f]/.test(value)
    || !path.isAbsolute(value)) {
    invalid("INVALID_SETTINGS", "mainFolder must be null or an absolute filesystem path.", {
      operation,
      field: "mainFolder",
    });
  }
  return value;
}

function validateRelativeMirrorFolder(value, operation) {
  if (typeof value !== "string" || value.length === 0 || value.trim() !== value) {
    invalid("UNSAFE_MIRROR_PATH", "relativeMirrorFolder must be a non-empty relative path.", {
      operation,
      field: "relativeMirrorFolder",
    });
  }
  if (/[\u0000-\u001f\u007f]/.test(value)
    || value.includes("\\")
    || path.posix.isAbsolute(value)
    || path.win32.isAbsolute(value)) {
    invalid("UNSAFE_MIRROR_PATH", "relativeMirrorFolder must remain within mainFolder.", {
      operation,
      field: "relativeMirrorFolder",
    });
  }
  const segments = value.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")
    || path.posix.normalize(value) !== value) {
    invalid("UNSAFE_MIRROR_PATH", "relativeMirrorFolder is malformed or traverses outside mainFolder.", {
      operation,
      field: "relativeMirrorFolder",
    });
  }
  return value;
}

// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function validateRootPageUrl(value, operation) {
  if (typeof value !== "string" || value.length === 0 || value.trim() !== value) {
    invalid("INVALID_SETTINGS", "rootPageUrl must be a non-empty HTTPS URL.", {
      operation,
      field: "rootPageUrl",
    });
  }
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) throw new Error("unsafe URL");
  } catch (error) {
    invalid("INVALID_SETTINGS", "rootPageUrl must be a non-empty HTTPS URL.", {
      operation,
      field: "rootPageUrl",
      cause: error,
    });
  }
  return value;
}

function validateDisplayTitle(value, operation) {
  if (typeof value !== "string" || value.length === 0 || /[\u0000-\u001f\u007f]/.test(value)) {
    invalid("INVALID_SETTINGS", "displayTitle must be a non-empty string.", {
      operation,
      field: "displayTitle",
    });
  }
  return value;
}

function validateConnection(value, operation) {
  if (!isRecord(value)) {
    invalid("INVALID_CONNECTION_METADATA", "Connection metadata is invalid.", {
      operation,
      field: "connection",
    });
  }
  const keys = Object.keys(value);
  if (keys.some((key) => SECRET_KEY_PATTERN.test(key))) {
    invalid("SECRET_METADATA_REJECTED", "Secret connection metadata cannot be persisted.", {
      operation,
      field: "connection",
    });
  }
  if (!hasExactKeys(value, CONNECTION_KEYS)
    || (value.status !== "connected" && value.status !== "disconnected")
    || (value.workspaceId !== null
      && (typeof value.workspaceId !== "string"
        || value.workspaceId.length === 0
        || value.workspaceId.trim() !== value.workspaceId
        || /[\u0000-\u001f\u007f]/.test(value.workspaceId)))
    || (value.status === "connected" && value.workspaceId === null)
    || (value.status === "disconnected" && value.workspaceId !== null)) {
    invalid("INVALID_CONNECTION_METADATA", "Connection metadata is invalid.", {
      operation,
      field: "connection",
    });
  }
  return {
    status: value.status,
    workspaceId: value.workspaceId,
  };
}

function validateProject(value, operation) {
  if (!isRecord(value) || !hasExactKeys(value, PROJECT_KEYS)) {
    invalid("INVALID_PROJECT", "A configured project record is invalid.", {
      operation,
      field: "projects",
    });
  }
  if (typeof value.paused !== "boolean") {
    invalid("INVALID_PROJECT", "A configured project pause value must be boolean.", {
      operation,
      field: "paused",
    });
  }
  return {
    rootPageId: validateIdentity(value.rootPageId, "rootPageId", operation),
    rootPageUrl: validateRootPageUrl(value.rootPageUrl, operation),
    displayTitle: validateDisplayTitle(value.displayTitle, operation),
    relativeMirrorFolder: validateRelativeMirrorFolder(value.relativeMirrorFolder, operation),
    paused: value.paused,
  };
}

function validateSettings(value, options = {}) {
  const operation = options.operation || "validate_settings";
  if (!isRecord(value)) {
    invalid("INVALID_SETTINGS", "Stored settings must be an object.", { operation });
  }
  if (value.schemaVersion !== SETTINGS_SCHEMA_VERSION) {
    invalid("UNSUPPORTED_SCHEMA_VERSION", "The settings schema version is unsupported.", {
      operation,
      field: "schemaVersion",
    });
  }
  if (!hasExactKeys(value, SETTINGS_KEYS)
    || typeof value.startAtLogin !== "boolean"
    || typeof value.globallyPaused !== "boolean"
    || !Array.isArray(value.projects)) {
    invalid("INVALID_SETTINGS", "The settings document does not match schema version 1.", {
      operation,
    });
  }

  const projects = value.projects.map((project) => validateProject(project, operation));
  const identities = new Set();
  for (const project of projects) {
    if (identities.has(project.rootPageId)) {
      invalid("DUPLICATE_PROJECT", "Configured project identities must be unique.", {
        operation,
        field: "rootPageId",
        projectId: project.rootPageId,
      });
    }
    identities.add(project.rootPageId);
  }

  return {
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    mainFolder: validateMainFolder(value.mainFolder, operation),
    startAtLogin: value.startAtLogin,
    globallyPaused: value.globallyPaused,
    connection: validateConnection(value.connection, operation),
    projects,
  };
}

// Read compatibility for retained V1 profiles only. Do not rewrite the original
// document at startup or relax the canonical schema used for new mutations.
function normalizeLegacySettings(value) {
  if (!isRecord(value) || value.schemaVersion !== SETTINGS_SCHEMA_VERSION) return value;
  const normalized = { ...value };
  if (Object.hasOwn(normalized, "storageIdentity") && normalized.storageIdentity === null) {
    delete normalized.storageIdentity;
  }
  if (isRecord(value.connection) && Object.hasOwn(value.connection, "workspaceName")
    && (value.connection.workspaceName === null || typeof value.connection.workspaceName === "string")) {
    normalized.connection = { ...value.connection };
    delete normalized.connection.workspaceName;
  }
  return normalized;
}

function validateStoredSettings(value, options = {}) {
  return validateSettings(normalizeLegacySettings(value), options);
}

function sameSettings(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function serializeMutation(key, operation) {
  const previous = mutationQueues.get(key) || Promise.resolve();
  const current = previous.catch(() => {}).then(operation);
  const tail = current.catch(() => {});
  mutationQueues.set(key, tail);
  tail.then(() => {
    if (mutationQueues.get(key) === tail) mutationQueues.delete(key);
  });
  return current;
}

class SettingsRepository {
  constructor(options = {}) {
    if (typeof options.stateDirectory !== "string"
      || options.stateDirectory.length === 0
      || options.stateDirectory.includes("\0")) {
      throw new TypeError("stateDirectory must be a non-empty filesystem path.");
    }
    this.fs = options.fileSystem || fs;
    this.randomId = options.randomId || randomUUID;
    this.stateDirectory = path.resolve(options.stateDirectory);
    this.settingsPath = path.join(this.stateDirectory, SETTINGS_FILE);
  }

  async load() {
    return snapshot(await this.readCurrent());
  }

  async listProjects() {
    const settings = await this.readCurrent();
    return deepFreeze(settings.projects.map((project) => snapshot(project)));
  }

  async getProject(rootPageId) {
    validateIdentity(rootPageId, "rootPageId", "get_project");
    const settings = await this.readCurrent();
    const project = settings.projects.find((candidate) => candidate.rootPageId === rootPageId);
    return project ? snapshot(project) : null;
  }

  async getProjectByRootPageId(rootPageId) {
    return this.getProject(rootPageId);
  }

  async setMainFolder(mainFolder) {
    return this.mutate("set_main_folder", (settings) => {
      settings.mainFolder = validateMainFolder(mainFolder, "set_main_folder");
      return settings;
    });
  }

  async setStartAtLogin(startAtLogin) {
    if (typeof startAtLogin !== "boolean") {
      invalid("INVALID_SETTINGS", "startAtLogin must be boolean.", {
        operation: "set_start_at_login",
        field: "startAtLogin",
      });
    }
    return this.mutate("set_start_at_login", (settings) => {
      settings.startAtLogin = startAtLogin;
      return settings;
    });
  }

  async setGlobalPause(paused) {
    if (typeof paused !== "boolean") {
      invalid("INVALID_SETTINGS", "globallyPaused must be boolean.", {
        operation: "set_global_pause",
        field: "globallyPaused",
      });
    }
    return this.mutate("set_global_pause", (settings) => {
      settings.globallyPaused = paused;
      return settings;
    });
  }

  async setConnectionMetadata(connection) {
    const normalized = validateConnection(connection, "set_connection_metadata");
    return this.mutate("set_connection_metadata", (settings) => {
      settings.connection = normalized;
      return settings;
    });
  }

  async addProject(project, options = {}) {
    const normalized = validateProject(project, "add_project");
    return this.mutate("add_project", async (settings) => {
      if (settings.projects.some((candidate) => rootIdentity(candidate.rootPageId) === rootIdentity(normalized.rootPageId))) {
        invalid("DUPLICATE_PROJECT", "The project is already registered.", {
          operation: "add_project",
          field: "rootPageId",
          projectId: normalized.rootPageId,
        });
      }
      if (options.registration) {
        const expected = options.registration;
        if (JSON.stringify(settings.connection) !== JSON.stringify(expected.connection)) {
          invalid("REGISTRATION_CONNECTION_CHANGED", "Connection changed. Validate the project again.", { operation: "add_project" });
        }
        if (settings.mainFolder !== expected.mainFolder) {
          invalid("REGISTRATION_CONTEXT_CHANGED", "Storage or connection changed. Validate the project again.", { operation: "add_project" });
        }
        const destination = await inspectDestination(settings.mainFolder, this.fs);
        if (expected.destination && (destination.canonical !== expected.destination.canonical
          || destination.device !== expected.destination.device || destination.inode !== expected.destination.inode)) {
          invalid("REGISTRATION_CONTEXT_CHANGED", "Storage identity changed. Validate the project again.", { operation: "add_project" });
        }
        normalized.relativeMirrorFolder = createMirrorFolderName(normalized.displayTitle,
          normalized.rootPageId, settings.projects, destination.entries);
      }
      if (settings.projects.some(candidate => folderIdentity(candidate.relativeMirrorFolder) === folderIdentity(normalized.relativeMirrorFolder))) {
        invalid("DUPLICATE_MIRROR_FOLDER", "The mirror folder is already reserved.", { operation: "add_project" });
      }
      settings.projects.push(normalized);
      return settings;
    });
  }

  async updateProject(rootPageId, updates) {
    validateIdentity(rootPageId, "rootPageId", "update_project");
    if (!isRecord(updates)
      || Object.keys(updates).length === 0
      || Object.keys(updates).some((key) => !PROJECT_UPDATE_KEYS.has(key))) {
      invalid("INVALID_PROJECT_UPDATE", "Project updates cannot change rootPageId or add fields.", {
        operation: "update_project",
        field: "projects",
        projectId: rootPageId,
      });
    }
    const proposedUpdates = deepCopy(updates);
    return this.mutate("update_project", (settings) => {
      const index = settings.projects.findIndex((project) => project.rootPageId === rootPageId);
      if (index < 0) this.projectNotFound("update_project", rootPageId);
      settings.projects[index] = validateProject({
        ...settings.projects[index],
        ...proposedUpdates,
        rootPageId,
      }, "update_project");
      return settings;
    });
  }

  async setProjectPause(rootPageId, paused) {
    validateIdentity(rootPageId, "rootPageId", "set_project_pause");
    if (typeof paused !== "boolean") {
      invalid("INVALID_PROJECT", "Project pause state must be boolean.", {
        operation: "set_project_pause",
        field: "paused",
        projectId: rootPageId,
      });
    }
    return this.mutate("set_project_pause", (settings) => {
      const project = settings.projects.find((candidate) => candidate.rootPageId === rootPageId);
      if (!project) this.projectNotFound("set_project_pause", rootPageId);
      project.paused = paused;
      return settings;
    });
  }

  async removeProject(rootPageId) {
    validateIdentity(rootPageId, "rootPageId", "remove_project");
    return this.mutate("remove_project", (settings) => {
      const index = settings.projects.findIndex((project) => project.rootPageId === rootPageId);
      if (index < 0) this.projectNotFound("remove_project", rootPageId);
      settings.projects.splice(index, 1);
      return settings;
    });
  }

  projectNotFound(operation, rootPageId) {
    invalid("PROJECT_NOT_FOUND", "The project is not registered.", {
      operation,
      field: "rootPageId",
      projectId: rootPageId,
    });
  }

  mutate(operation, update) {
    return serializeMutation(this.settingsPath, async () => {
      const current = await this.readCurrent();
      const proposed = await update(deepCopy(current));
      const next = validateSettings(proposed, { operation });
      if (sameSettings(current, next)) return snapshot(current);
      await this.writeSettings(next, operation);
      return snapshot(next);
    });
  }

  async readCurrent() {
    let serialized;
    try {
      serialized = await this.fs.readFile(this.settingsPath, "utf8");
    } catch (error) {
      if (error?.code === "ENOENT") return defaultSettings();
      throw new SettingsRepositoryError(
        "SETTINGS_READ_FAILED",
        "Settings could not be read.",
        { operation: "load_settings", cause: error },
      );
    }

    let parsed;
    try {
      parsed = JSON.parse(serialized);
    } catch (error) {
      throw new SettingsRepositoryError(
        "MALFORMED_SETTINGS",
        "Stored settings JSON is malformed.",
        { operation: "load_settings", cause: error },
      );
    }
    return validateStoredSettings(parsed, { operation: "load_settings" });
  }

  async writeSettings(settings, operation) {
    const serialized = `${JSON.stringify(settings, null, 2)}\n`;
    const temporaryPath = path.join(
      this.stateDirectory,
      `.${SETTINGS_FILE}.tmp-${this.randomId()}`,
    );
    let temporaryOwned = false;
    try {
      await this.fs.mkdir(this.stateDirectory, { recursive: true, mode: 0o700 });
      await this.writeExclusiveFile(temporaryPath, serialized);
      temporaryOwned = true;
      const staged = JSON.parse(await this.fs.readFile(temporaryPath, "utf8"));
      validateSettings(staged, { operation: "validate_staged_settings" });
      await this.fs.rename(temporaryPath, this.settingsPath);
      temporaryOwned = false;
    } catch (error) {
      throw new SettingsRepositoryError(
        "SETTINGS_WRITE_FAILED",
        "Settings could not be replaced safely.",
        { operation, cause: error },
      );
    } finally {
      if (temporaryOwned) await this.fs.rm(temporaryPath, { force: true }).catch(() => {});
    }
  }

  async writeExclusiveFile(filePath, content) {
    let handle;
    try {
      handle = await this.fs.open(filePath, "wx", 0o600);
      await handle.writeFile(content, "utf8");
      await handle.sync();
      await handle.close();
      handle = null;
    } catch (error) {
      if (handle) await handle.close().catch(() => {});
      await this.fs.rm(filePath, { force: true }).catch(() => {});
      throw error;
    }
  }
}

module.exports = {
  SETTINGS_FILE,
  SETTINGS_SCHEMA_VERSION,
  SettingsRepository,
  SettingsRepositoryError,
  defaultSettings,
  validateSettings,
  validateStoredSettings,
};
