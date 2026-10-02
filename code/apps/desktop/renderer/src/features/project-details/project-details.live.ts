import type {
  ProjectDetailsIntent,
  ProjectDetailsService,
  ProjectDetailsSnapshot,
} from "./project-details.types";
import {
  mapDesktopProjectSyncSnapshot,
  resolveLiveProjectCondition,
  toDesktopSyncMode,
  type DesktopSyncApi,
} from "../projects";

export type DesktopProjectDetailsApi = NonNullable<
  Window["docnest"]
>["projectDetails"];

export function mapDesktopProjectDetailsSnapshot(
  snapshot: DocNestDesktopProjectDetailsSnapshot,
): ProjectDetailsSnapshot {
  return {
    projectKey: snapshot.projectKey,
    title: snapshot.title,
    notionRootUrl: snapshot.notionRootUrl,
    localPath: snapshot.localPath ?? "Not configured",
    activity: "idle",
    condition: resolveLiveProjectCondition({
      storage: snapshot.storage,
      connection: snapshot.connection,
      background: snapshot.background,
      paused: snapshot.paused,
      hasConflict: false,
    }),
    tree: snapshot.tree,
  };
}

function mapIntent(
  intent: ProjectDetailsIntent,
): DocNestDesktopProjectDetailsCommand | null {
  switch (intent.type) {
    case "copyPath":
      return { type: "copyProjectPath" };
    case "openFolder":
      return { type: "openProjectFolder" };
    case "pauseProject":
      return { type: "setProjectPause", paused: true };
    case "resumeProject":
      return { type: "setProjectPause", paused: false };
    case "revealFile":
      return { type: "revealProjectFile", nodeKey: intent.nodeKey };
    case "syncProject":
    case "viewProgress":
    case "cancelRun":
    case "retryProject":
    case "reviewConflict":
    case "removeProject":
      return null;
  }
}

export function createProjectDetailsLiveService(
  projectKey: string,
  api: DesktopProjectDetailsApi,
  syncApi: DesktopSyncApi,
): ProjectDetailsService {
  let cachedSnapshot: ProjectDetailsSnapshot | null = null;
  const listeners = new Set<Parameters<ProjectDetailsService["subscribe"]>[0]>();

  function emitSnapshot(snapshot: ProjectDetailsSnapshot) {
    const event = { type: "snapshotChanged", snapshot } as const;
    for (const listener of listeners) listener(event);
  }

  function mergeSyncState(
    snapshot: DocNestDesktopProjectDetailsSnapshot,
    desktopSyncSnapshot: DocNestDesktopSyncSnapshot,
  ) {
    const base = mapDesktopProjectDetailsSnapshot(snapshot);
    const sync = mapDesktopProjectSyncSnapshot(desktopSyncSnapshot);
    return {
      ...base,
      activity: sync.activity,
      cancelable: sync.cancelable,
      condition: resolveLiveProjectCondition({
        storage: snapshot.storage,
        connection: snapshot.connection,
        background: snapshot.background,
        paused: snapshot.paused,
        hasConflict: sync.hasConflict,
      }),
      ...(sync.latestRun !== undefined ? { latestRun: sync.latestRun } : {}),
      ...(sync.progress !== undefined ? { progress: sync.progress } : {}),
    };
  }

  async function loadSnapshot() {
    const [snapshot, syncSnapshot] = await Promise.all([
      api.getSnapshot(projectKey),
      syncApi.getSnapshot(projectKey),
    ]);
    cachedSnapshot = mergeSyncState(snapshot, syncSnapshot);
    return cachedSnapshot;
  }

  return {
    async getSnapshot() {
      if (cachedSnapshot !== null) return cachedSnapshot;
      return loadSnapshot();
    },

    async perform(intent) {
      if (intent.type === "cancelRun") {
        await syncApi.perform({ type: "cancelProject", projectKey });
        cachedSnapshot = await loadSnapshot();
        emitSnapshot(cachedSnapshot);
        return;
      }

      if (intent.type === "syncProject" || intent.type === "retryProject") {
        if (cachedSnapshot === null) {
          cachedSnapshot = await loadSnapshot();
        }
        const currentSnapshot = cachedSnapshot;
        const syncingSnapshot: ProjectDetailsSnapshot = {
          ...currentSnapshot,
          activity: "syncing",
          cancelable: true,
          progress: { kind: "indeterminate", stage: "Synchronizing…" },
        };
        cachedSnapshot = syncingSnapshot;
        emitSnapshot(syncingSnapshot);
        await syncApi.perform(intent.type === "retryProject"
          ? { type: "retryProject", projectKey }
          : {
              type: "runProject",
              projectKey,
              mode: toDesktopSyncMode(intent.mode),
            });
        cachedSnapshot = await loadSnapshot();
        emitSnapshot(cachedSnapshot);
        return;
      }

      const command = mapIntent(intent);
      if (command === null) return;

      const snapshot = await api.perform(projectKey, command);
      cachedSnapshot = mergeSyncState(
        snapshot,
        await syncApi.getSnapshot(projectKey),
      );
      emitSnapshot(cachedSnapshot);
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
