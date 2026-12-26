/*
 * Purpose: Connects Notion, credentials, native safety, and project storage behind desktop coordination barriers.
 * Used by:
 *   - apps/desktop/main/src/add-project-ipc.cjs
 *   - apps/desktop/main/src/main.cjs
 *   - apps/desktop/main/src/settings-ipc.cjs
 *   - apps/desktop/main/src/sync-coordinator.cjs
 *   - tests/engine/scheduling-metadata.test.cjs
 *   - tests/helpers/automatic-sync-qa.cjs
 *   - tests/integration/desktop-conflicts.test.cjs
 *   - tests/integration/desktop-notion-rate-limit.test.cjs
 *   - tests/integration/desktop-packaging.test.cjs
 *   - tests/integration/desktop-project-removal.test.cjs
 *   - tests/integration/desktop-runtime-storage-policy.test.cjs
 *   - tests/integration/desktop-storage-change.test.cjs
 *   - tests/integration/rel03-recovery.test.cjs
 *   - tests/integration/restart-recovery.test.cjs
 */
"use strict";
const { nativeHelperSources } = require("../../../../packages/platform-macos/src/native-helper-sources.cjs");


const { resolvePackagedHelper } = require("./packaged-helper.cjs");
const { notionRequestQueue } = require("./notion-request-queue.cjs");
const { randomUUID } = require("node:crypto");
const { ConflictResolver } = require("../../../../packages/sync-core/src/conflict-resolver.cjs");
const { validateConflictCommand, validateConflictProjectKey } = require("./legacy-conflict-command.cjs");
const { constants: fsConstants } = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const { storageIssueCode } = require("../../../../packages/shared-contracts/src/sync-issues.cjs");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const {
  MacOSSafeFilesystem,
} = require("../../../../packages/platform-macos/src/safe-filesystem.cjs");
const {
  createSafeFilesystemCommandExecutor,
} = require("../../../../packages/platform-macos/src/safe-filesystem-command-executor.cjs");
const {
  AssetRetriever,
} = require("../../../../packages/sync-core/src/asset-retriever.cjs");
const {
  NotionHierarchyDiscovery,
} = require("../../../../packages/sync-core/src/notion-hierarchy-discovery.cjs");
const {
  NotionReader,
} = require("../../../../packages/sync-core/src/notion-reader.cjs");
const {
  SyncEngine,
} = require("../../../../packages/sync-core/src/sync-engine.cjs");
const {
  SyncProjectStorage,
} = require("../../../../packages/storage/src/sync-project-storage.cjs");
const {
  SettingsRepository,
} = require("../../../../packages/storage/src/settings-repository.cjs");
const {
  MacOSKeychainCredentialStore,
} = require("../../../../packages/platform-macos/src/macos-keychain-credential-store.cjs");
const {
  createSecurityCommandExecutor,
} = require("../../../../packages/platform-macos/src/security-command-executor.cjs");

const NOTION_API_BASE_URL = "https://api.notion.com/v1";
const NOTION_VERSION = "2026-03-11";
const SYNC_MODES = new Set(["incremental", "refresh_hierarchy", "full"]);

function runtimeError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function pathIsInside(parentPath, candidatePath) {
  const relative = path.relative(parentPath, candidatePath);
  return relative.length > 0
    && relative !== ".."
    && !relative.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relative);
}

// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
async function requireMainFolder(mainFolder) {
  try {
    const realMainFolder = await fs.realpath(mainFolder);
    const stats = await fs.stat(realMainFolder);
    if (!stats.isDirectory()) throw new Error("Not a directory.");
    await fs.access(realMainFolder, fsConstants.W_OK);
    return realMainFolder;
  } catch (error) {
    throw runtimeError(storageIssueCode(error) ?? "STORAGE_UNAVAILABLE", "The configured storage folder is unavailable.");
  }
}

async function prepareStorageRoot(realMainFolder, relativeMirrorFolder, createIfMissing = true) {
  const storageRoot = path.resolve(realMainFolder, relativeMirrorFolder);
  if (!pathIsInside(realMainFolder, storageRoot)) {
    throw runtimeError("UNSAFE_PATH", "The project storage path is unsafe.");
  }

  let stats;
  try {
    stats = await fs.lstat(storageRoot);
  } catch (error) {
    if (error?.code !== "ENOENT") {
      throw runtimeError(storageIssueCode(error) ?? "UNSAFE_PATH", "The project storage path is unsafe.");
    }
    if (!createIfMissing) throw runtimeError("STORAGE_UNAVAILABLE", "The configured project folder is unavailable.");

    let realParent;
    try {
      realParent = await fs.realpath(path.dirname(storageRoot));
    } catch (error) {
      throw runtimeError(storageIssueCode(error) ?? "UNSAFE_PATH", "The project storage path is unsafe.");
    }
    if (realParent !== realMainFolder && !pathIsInside(realMainFolder, realParent)) {
      throw runtimeError("UNSAFE_PATH", "The project storage path is unsafe.");
    }

    try {
      await fs.mkdir(storageRoot, { mode: 0o700 });
    } catch (error) {
      if (error?.code !== "EEXIST") {
        throw runtimeError(storageIssueCode(error) ?? "STORAGE_UNAVAILABLE", "The project storage folder is unavailable.");
      }
    }

    try {
      stats = await fs.lstat(storageRoot);
    } catch (error) {
      throw runtimeError(storageIssueCode(error) ?? "UNSAFE_PATH", "The project storage path is unsafe.");
    }
  }

  if (!stats.isDirectory() || stats.isSymbolicLink()) {
    throw runtimeError("UNSAFE_PATH", "The project storage path is unsafe.");
  }

  let realStorageRoot;
  try {
    realStorageRoot = await fs.realpath(storageRoot);
  } catch (error) {
    throw runtimeError(storageIssueCode(error) ?? "UNSAFE_PATH", "The project storage path is unsafe.");
  }
  if (!pathIsInside(realMainFolder, realStorageRoot)) {
    throw runtimeError("UNSAFE_PATH", "The project storage path is unsafe.");
  }
  return storageRoot;
}

function errorContainsSecret(error, secret) {
  if (typeof error === "string") return error.includes(secret);
  return [error?.message, error?.stack, error?.cause?.message]
    .some((value) => typeof value === "string" && value.includes(secret));
}

async function safeNotionHttpError(response) {
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }

  const error = new Error("The Notion request failed.");
  error.status = response.status;
  const retryAfter = response.headers?.get?.("retry-after")
    ?? body?.additional_data?.retry_after;
  if (typeof retryAfter === "string" && retryAfter.trim() !== ""
    && Number.isFinite(Number(retryAfter)) && Number(retryAfter) >= 0) {
    error.headers = { "retry-after": retryAfter };
  }
  if (body?.additional_data?.rate_limit_reason === "public_api_request_blocked") {
    error.rateLimitReason = "public_api_request_blocked";
  }
  if (body !== null && typeof body === "object" && !Array.isArray(body)
    && typeof body.code === "string") {
    error.code = body.code;
  }
  return error;
}

function createNotionRequest(fetchImpl, token, requestQueue = notionRequestQueue, { onCooldown } = {}) {
  return async function request(url, signal) {
    return requestQueue.run(async () => {
      let response;
      try {
        response = await fetchImpl(url, {
          method: "GET",
          headers: {
            Authorization: `Bearer ${token}`,
            "Notion-Version": NOTION_VERSION,
          },
          signal,
        });
      } catch (error) {
        if (errorContainsSecret(error, token)) {
          throw new Error("The Notion network request failed.");
        }
        throw error;
      }

      if (!response.ok) throw await safeNotionHttpError(response);
      return response.json();
    }, signal, onCooldown);
  };
}

function createNotionApi(fetchImpl, token, requestQueue = notionRequestQueue, observer) {
  const request = createNotionRequest(fetchImpl, token, requestQueue, observer);
  return Object.freeze({
    retrievePage({ pageId, signal }) {
      return request(`${NOTION_API_BASE_URL}/pages/${encodeURIComponent(pageId)}`, signal);
    },

    listBlockChildren({ blockId, startCursor, pageSize, signal }) {
      const query = new URLSearchParams();
      query.set("page_size", String(pageSize));
      if (startCursor !== undefined && startCursor !== null) {
        query.set("start_cursor", startCursor);
      }
      return request(
        `${NOTION_API_BASE_URL}/blocks/${encodeURIComponent(blockId)}/children?${query}`,
        signal,
      );
    },

    retrieveBlock({ blockId, signal }) {
      return request(`${NOTION_API_BASE_URL}/blocks/${encodeURIComponent(blockId)}`, signal);
    },
  });
}

function createDownloadAdapter(fetchImpl) {
  return Object.freeze({
    async download({ url, signal }) {
      const response = await fetchImpl(url, { method: "GET", signal });
      if (!response.ok) {
        const error = new Error("The asset download failed.");
        error.status = response.status;
        throw error;
      }
      const bytes = Buffer.from(await response.arrayBuffer());
      return { bytes };
    },
  });
}

// Cancellation is observed around asynchronous boundaries so a later result cannot silently
// continue work after the caller stopped waiting.
function createSyncRuntime(options = {}) {
  let nativeHelperBuildPromise;
  function ensureNativeHelper() {
    if (!nativeHelperBuildPromise) {
      nativeHelperBuildPromise = (async () => {
        if (options.isPackaged) return resolvePackagedHelper(options.resourcesPath);
        const nativeDirectory = path.join(options.stateDirectory, "native");
        const helperExecutable = path.join(nativeDirectory, "docnest-safe-filesystem");
        const source = path.resolve(
          __dirname,
          "../../../../packages/platform-macos/native/docnest-safe-filesystem.c",
        );
        await fs.mkdir(nativeDirectory, { recursive: true, mode: 0o700 });
        await promisify(execFile)("/usr/bin/xcrun", [
          "clang",
          "-std=c11",
          "-Wall",
          "-Wextra",
          "-Werror",
          "-Wpedantic",
          "-Wconversion",
          "-Wshadow",
          "-Wformat=2",
          "-Wstrict-prototypes",
          "-Wmissing-prototypes",
          ...nativeHelperSources(source),
          "-o",
          helperExecutable,
        ]);
        return helperExecutable;
      })();
    }
    return nativeHelperBuildPromise;
  }

  const repository = options.repository ?? new SettingsRepository({
    stateDirectory: options.stateDirectory,
  });
  const credentialStore = options.credentialStore ?? new MacOSKeychainCredentialStore({
    executor: createSecurityCommandExecutor(),
  });
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    throw new TypeError("A fetch implementation is required.");
  }

  async function prepareProjectStorage(projectKey, requireConnection = false, createIfMissing = true) {
    const project = await repository.getProject(projectKey);
    if (project === null) {
      throw runtimeError("PROJECT_NOT_FOUND", "The project is not configured.");
    }

    const settings = await repository.load();
    if (requireConnection && settings.connection.status !== "connected") {
      throw runtimeError("NOTION_DISCONNECTED", "Notion is disconnected.");
    }
    if (settings.mainFolder === null) {
      throw runtimeError("STORAGE_UNAVAILABLE", "The configured storage folder is unavailable.");
    }

    const realMainFolder = await requireMainFolder(settings.mainFolder);
    const storageRoot = await prepareStorageRoot(
      realMainFolder,
      project.relativeMirrorFolder,
      createIfMissing,
    );
    const helperExecutable = options.safeFilesystemFactory ? null : await ensureNativeHelper();
    const safeFilesystemFactory = options.safeFilesystemFactory ?? (async (rootPath) =>
      new MacOSSafeFilesystem({
        rootPath,
        helperExecutable,
        executor: createSafeFilesystemCommandExecutor(helperExecutable),
      }));
    const storage = new SyncProjectStorage({ safeFilesystemFactory,
      notionAuthoritative: options.notionAuthoritative !== false,
      policyCheckpoint: options.policyCheckpoint });
    return { project, settings, storageRoot, storage };
  }

  async function runProjectWork(input) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new TypeError("A project sync request is required.");
    }
    if (typeof input.projectKey !== "string" || input.projectKey.length === 0) {
      throw new TypeError("projectKey must be a non-empty string.");
    }
    if (!SYNC_MODES.has(input.mode)) {
      throw new TypeError("mode must be incremental, refresh_hierarchy, or full.");
    }

    const { project, storageRoot, storage } = await prepareProjectStorage(input.projectKey, true);
    const existing = await storage.readCommittedMetadata({
      storageRoot,
      projectId: project.rootPageId,
      rootPageId: project.rootPageId,
    });
    let effectiveMode = input.mode;
    if (input.mode === "incremental"
      && existing.status === "ready"
      && existing.project
      && Array.isArray(existing.project.authoritativeHierarchy)
      && existing.project.authoritativeHierarchy.length === 0) {
      effectiveMode = "full";
    }
    const token = await credentialStore.readToken();
    const notionApi = createNotionApi(fetchImpl, token);
    const reader = new NotionReader({ api: notionApi });
    const hierarchyDiscovery = new NotionHierarchyDiscovery({ reader });
    const assetRetriever = new AssetRetriever({
      notionApi,
      download: createDownloadAdapter(fetchImpl),
    });
    const engine = new SyncEngine({
      reader,
      hierarchyDiscovery,
      assetRetriever,
      storage,
    });

    const result = await engine.run({
      projectId: project.rootPageId,
      rootPageId: project.rootPageId,
      storageRoot,
      mode: effectiveMode,
      signal: input.signal,
      onProgress: (progress) => input.onProgress?.(progress, effectiveMode),
    });
    // Locations come only from this project's already-loaded managed manifest.
    // A missing entry stays unknown; no filesystem search or guessed filename.
    const managedPaths = new Map((existing.status === "ready" ? existing.pages : [])
      .map((page) => [page.entry.pageId, page.entry.targetRelativePath]));
    const { issuesFromResult } = require("../../../../packages/shared-contracts/src/sync-issues.cjs");
    return { ...result, issues: issuesFromResult({ ...result,
      failures: result.failures.map((failure) => ({ ...failure, relativePath: managedPaths.get(failure.pageId) })),
    }) };

  }

  // Display/eligibility reads observe only the atomically published manifest.
  // Recovery remains a startup/write responsibility; blocked projects stay unavailable.
  async function getSchedulingState(projectKey) {
    if (!startupRecoveryComplete || storageChanging || removingProjects.has(projectKey) || recoveryBlockedProjects.has(projectKey)) {
      throw runtimeError("STORAGE_UNAVAILABLE", "Scheduling state is unavailable.");
    }
    const { storageRoot, storage, project } = await prepareProjectStorage(projectKey, false, false);
    const state = await storage.readSchedulingState({ storageRoot, projectId: projectKey, rootPageId: project.rootPageId });
    if (!startupRecoveryComplete || storageChanging || removingProjects.has(projectKey) || recoveryBlockedProjects.has(projectKey)) {
      throw runtimeError("STORAGE_UNAVAILABLE", "Scheduling state is unavailable.");
    }
    return state;
  }

  async function getCommittedStateWork(projectKey) {
    const { project, storageRoot, storage } = await prepareProjectStorage(projectKey);
    const snapshot = await storage.load({
      storageRoot,
      projectId: project.rootPageId,
      rootPageId: project.rootPageId,
    });
    if (snapshot.status !== "ready") {
      throw runtimeError("STORAGE_UNAVAILABLE", "The committed sync state is unavailable.");
    }
    return snapshot.project;
  }

  async function applyRemovalCandidate(projectKey, candidate) {
    if (candidate?.projectId !== projectKey) throw runtimeError("INVALID_REMOVAL_CANDIDATE", "Cleanup belongs to a different project.");
    const { storageRoot, storage } = await prepareProjectStorage(projectKey);
    return storage.applyRemovalCandidate({ storageRoot, candidate });
  }

  async function getCleanupStatusWork(projectKey) {
    const { storageRoot, storage } = await prepareProjectStorage(projectKey, false, false);
    return storage.cleanupState({ storageRoot, projectId: projectKey });
  }

  // Cancellation is observed around asynchronous boundaries so a later result cannot silently
  // continue work after the caller stopped waiting.
  async function finishCleanupWork(projectKey, signal) {
    const { project, storageRoot, storage } = await prepareProjectStorage(projectKey);
    let state = await storage.cleanupState({ storageRoot, projectId: projectKey });
    if (state.candidates.length === 0) return { pendingCount: state.pendingCount };
    const snapshot = await storage.load({ storageRoot, projectId: projectKey, rootPageId: project.rootPageId });
    if (snapshot.status !== "ready") return { pendingCount: 1 };
    state = await storage.cleanupState({ storageRoot, projectId: projectKey });
    for (const candidate of state.candidates) {
      if (signal?.aborted) break;
      try { await storage.applyRemovalCandidate({ storageRoot, candidate }); }
      catch { /* Durable intent remains; native/manifest evidence decides completion. */ }
    }
    state = await storage.cleanupState({ storageRoot, projectId: projectKey });
    return { pendingCount: state.pendingCount };
  }

  // Evidence never leaves the main process. Each project retains only its current descriptor.
  const displayedConflicts = new Map();
  const pendingDecisions = new Set();

  async function getConflictSnapshotWork(projectKey) {
    validateConflictProjectKey(projectKey);
    if (options.notionAuthoritative !== false) return null;
    const { project, storageRoot, storage } = await prepareProjectStorage(projectKey);
    const snapshot = await storage.load({ storageRoot, projectId: project.rootPageId, rootPageId: project.rootPageId });
    if (snapshot.status !== "ready") throw runtimeError("STORAGE_UNAVAILABLE", "The conflict is unavailable.");
    const entries = snapshot.pages.map((item) => item.entry)
      .filter((entry) => entry.conflict?.state === "unresolved")
      .sort((a, b) => a.targetRelativePath < b.targetRelativePath ? -1 : a.targetRelativePath > b.targetRelativePath ? 1 : a.pageId.localeCompare(b.pageId));
    const entry = entries[0];
    if (!entry) {
      displayedConflicts.delete(projectKey);
      return null;
    }
    const evidence = JSON.stringify({ storageRoot, pageId: entry.pageId, targetRelativePath: entry.targetRelativePath, conflict: entry.conflict });
    let displayed = displayedConflicts.get(projectKey);
    if (displayed?.evidence !== evidence) {
      displayed = { descriptor: randomUUID(), evidence, storageRoot, pageId: entry.pageId, targetRelativePath: entry.targetRelativePath, conflict: entry.conflict };
      displayedConflicts.set(projectKey, displayed);
    }
    return {
      descriptor: displayed.descriptor,
      projectName: project.displayTitle,
      fileName: path.basename(entry.targetRelativePath),
      localPath: path.join(storageRoot, entry.targetRelativePath),
    };
  }

  async function resolveConflictWork(input) {
    const command = validateConflictCommand(input);
    if (options.notionAuthoritative !== false) return { status: "unavailable" };
    if (pendingDecisions.has(command.projectKey)) return { status: "unavailable" };
    pendingDecisions.add(command.projectKey);
    try {
      const displayed = displayedConflicts.get(command.projectKey);
      if (!displayed || displayed.descriptor !== command.descriptor) return { status: "stale" };
      const { project, storageRoot, storage } = await prepareProjectStorage(command.projectKey);
      if (storageRoot !== displayed.storageRoot) return { status: "stale" };
      const committed = await storage.load({ storageRoot, projectId: project.rootPageId, rootPageId: project.rootPageId });
      if (committed.status !== "ready") return { status: "unavailable" };
      const entry = committed.pages.find((item) => item.entry.pageId === displayed.pageId)?.entry;
      if (!entry || entry.targetRelativePath !== displayed.targetRelativePath) return { status: "stale" };
      // The resolver revalidates the decision evidence under the existing storage locks.
      // Keep Local and Later work offline; only replacement retrieves a credential.
      const remoteUnavailable = () => { throw new Error("Remote retrieval is unavailable for this action."); };
      let reader = { retrievePage: remoteUnavailable, readPage: remoteUnavailable };
      let assetRetriever = { retrieve: remoteUnavailable };
      if (command.action === "replace_latest") {
        const token = await credentialStore.readToken();
        const notionApi = createNotionApi(fetchImpl, token);
        reader = new NotionReader({ api: notionApi });
        assetRetriever = new AssetRetriever({ notionApi, download: createDownloadAdapter(fetchImpl) });
      }
      const result = await new ConflictResolver({ reader, assetRetriever, storage }).resolve({
        projectId: project.rootPageId, rootPageId: project.rootPageId,
        storageRoot, pageId: displayed.pageId, conflict: displayed.conflict, action: command.action,
      });
      if (["kept_local", "replaced", "deferred"].includes(result.status)) return { status: "completed" };
      if (["stale_conflict", "conflict_changed", "stale_evidence"].includes(result.status)) return { status: "stale" };
      return { status: "unavailable" };
    } catch {
      return { status: "unavailable" };
    } finally {
      pendingDecisions.delete(command.projectKey);
    }
  }

  async function hasUnresolvedConflict(projectKey) {
    try { return (await getConflictSnapshot(projectKey)) !== null; }
    catch { return false; }
  }

  const recoveryBlockedProjects = new Set();
  let startupRecoveryComplete = false;
  async function recoverStartup() {
    const settings = await repository.load();
    for (const project of settings.projects) {
      try {
        if (settings.mainFolder === null) continue;
        const main = await requireMainFolder(settings.mainFolder);
        const root = path.resolve(main, project.relativeMirrorFolder);
        if (!pathIsInside(main, root)) throw new Error("Unsafe storage");
        try { await fs.lstat(root); }
        catch (error) { if (error.code === "ENOENT") continue; throw error; }
        // Storage.load performs existing SafeFilesystem recovery under its project lock.
        // This path never reads credentials or contacts Notion, even when paused.
        await getCommittedStateWork(project.rootPageId);
      } catch { recoveryBlockedProjects.add(project.rootPageId); }
    }
    startupRecoveryComplete = true;
  }
  let storageChanging = false;
  const removingProjects = new Set();
  const projectOperations = new Map();
  function trackProjectOperation(projectKey, operation) {
    if (storageChanging) return Promise.reject(runtimeError("STORAGE_BUSY", "Storage is being changed."));
    if (removingProjects.has(projectKey)) {
      return Promise.reject(runtimeError("PROJECT_REMOVING", "The project is being removed."));
    }
    const operations = projectOperations.get(projectKey) ?? new Set();
    projectOperations.set(projectKey, operations);
    const promise = Promise.resolve().then(async () => {
      if (recoveryBlockedProjects.has(projectKey)) {
        // An unavailable volume may return during this process. Re-establish safe
        // committed state before admitting the requested operation, never bypass it.
        try { await getCommittedStateWork(projectKey); }
        catch (error) { throw runtimeError(storageIssueCode(error) ?? "STORAGE_UNAVAILABLE", "The committed storage state is unavailable."); }
        recoveryBlockedProjects.delete(projectKey);
      }
      return operation();
    });
    operations.add(promise);
    return promise.finally(() => {
      operations.delete(promise);
      if (operations.size === 0) projectOperations.delete(projectKey);
    });
  }
  function beginProjectRemoval(projectKey) {
    validateConflictProjectKey(projectKey);
    if (storageChanging) throw runtimeError("STORAGE_BUSY", "Storage is being changed.");
    if (removingProjects.has(projectKey)) throw runtimeError("PROJECT_REMOVING", "The project is being removed.");
    removingProjects.add(projectKey);
    return {
      wait: () => Promise.allSettled([...(projectOperations.get(projectKey) ?? [])]),
      release: () => { removingProjects.delete(projectKey); displayedConflicts.delete(projectKey); },
    };
  }
  const getCommittedState = (projectKey) => trackProjectOperation(projectKey, () => getCommittedStateWork(projectKey));
  const getConflictSnapshot = (projectKey) => trackProjectOperation(projectKey, () => getConflictSnapshotWork(projectKey));
  const runProject = (input) => trackProjectOperation(input?.projectKey, () => runProjectWork(input));
  const resolveConflict = async (input) => {
    const command = validateConflictCommand(input);
    return trackProjectOperation(command.projectKey, () => resolveConflictWork(command));
  };
  const applyRemoval = (projectKey, candidate) => trackProjectOperation(projectKey, () => applyRemovalCandidate(projectKey, candidate));
  async function cleanupProject(projectKey) {
    if (!removingProjects.has(projectKey) || (projectOperations.get(projectKey)?.size ?? 0) > 0) {
      throw runtimeError("PROJECT_NOT_QUIESCENT", "Project operations must finish before cleanup.");
    }
    const { project, storageRoot, storage } = await prepareProjectStorage(projectKey);
    return storage.cleanupProject({ storageRoot, projectId: project.rootPageId, rootPageId: project.rootPageId });
  }
  function beginStorageChange() {
    if (storageChanging || removingProjects.size > 0) throw runtimeError("STORAGE_BUSY", "Storage is busy.");
    storageChanging = true;
    return {
      wait: () => Promise.allSettled([...projectOperations.values()].flatMap((operations) => [...operations])),
      release: () => { storageChanging = false; displayedConflicts.clear(); },
    };
  }
  async function createMigrationFilesystem(rootPath) {
    const helperExecutable = await ensureNativeHelper();
    return new MacOSSafeFilesystem({ rootPath, helperExecutable, executor: createSafeFilesystemCommandExecutor(helperExecutable) });
  }
  return { recoverStartup, beginStorageChange, createMigrationFilesystem, runProject, getCommittedState, getSchedulingState, applyRemovalCandidate: applyRemoval, getConflictSnapshot,
    ...(options.notionAuthoritative !== false ? {
      getCleanupStatus: (projectKey) => trackProjectOperation(projectKey, () => getCleanupStatusWork(projectKey)),
      finishCleanup: (projectKey, signal) => trackProjectOperation(projectKey, () => finishCleanupWork(projectKey, signal)),
    } : {}),
    resolveConflict, hasUnresolvedConflict, beginProjectRemoval, cleanupProject };
}

module.exports = {
  createSyncRuntime,
  createNotionApi,
  createNotionRequest,
};
