/*
 * Purpose: Adapts the approved desktop bridge into project details view state and user actions; privileged work stays behind IPC.
 * Used by:
 *   - apps/desktop/renderer/src/app/interaction-hardening.test.tsx
 *   - apps/desktop/renderer/src/app/rel04-feedback.test.tsx
 *   - apps/desktop/renderer/src/app/ui-recovery.test.tsx
 *   - apps/desktop/renderer/src/components/rel03-recovery.test.tsx
 *   - apps/desktop/renderer/src/features/detailed-progress/detailed-progress.live.ts
 *   - apps/desktop/renderer/src/features/project-details/index.ts
 *   - apps/desktop/renderer/src/features/project-details/project-details.live.test.ts
 *   - apps/desktop/renderer/src/features/projects/project-sync-status.test.tsx
 *   - apps/desktop/renderer/src/features/projects/r05-live.test.ts
 *   - apps/desktop/renderer/src/features/projects/sync-mode.test.tsx
 */
import { observeSyncCompletion, type SyncCompletionObserver } from "../../services/sync-feedback";
import type {
  ProjectDetailsIntent,
  ProjectDetailsService,
  ProjectDetailsSnapshot,
} from "./project-details.types";
import {
  createProjectSyncRefresh,
  createSnapshotReader,
  mapDesktopProjectSyncSnapshot,
  resolveLiveProjectCondition,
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
    ...(snapshot.paused ? { projectPaused: true } : {}),
    condition: resolveLiveProjectCondition({
      storage: snapshot.storage,
      connection: snapshot.connection,
      background: snapshot.background,
      paused: snapshot.paused,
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
  const pendingControls = new Set<string>();
  const listeners = new Set<Parameters<ProjectDetailsService["subscribe"]>[0]>();

  const refresh = createProjectSyncRefresh(async () => {
    await loadSnapshot(); emitSnapshot();
  });
  function updateRefresh() {
    refresh.setActive(listeners.size > 0);
  }

  function emitSnapshot() {
    if (!cachedSnapshot) return;
    const snapshot = cachedSnapshot;
    updateRefresh();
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
      ...(sync.maintenance ? { maintenance: sync.maintenance } : {}),
      cancelable: sync.cancelable,
      activeMode: sync.activeMode,
      condition: resolveLiveProjectCondition({
        storage: snapshot.storage,
        connection: snapshot.connection,
        background: snapshot.background,
        paused: snapshot.paused,
      }),
      ...(sync.latestRun !== undefined ? { latestRun: sync.latestRun } : {}),
      ...(sync.progress !== undefined ? { progress: sync.progress } : {}),
    };
  }

  const reader = createSnapshotReader(async () => {
    const [snapshot, syncSnapshot] = await Promise.all([
      api.getSnapshot(projectKey), syncApi.getSnapshot(projectKey),
    ]);
    return mergeSyncState(snapshot, syncSnapshot);
  }, () => cachedSnapshot, (snapshot) => { cachedSnapshot = snapshot; updateRefresh(); });
  const loadSnapshot = () => reader.read();

  async function performIntent(intent: ProjectDetailsIntent, onSyncCompleted?: SyncCompletionObserver) {
    if (intent.type === "cancelRun") {
      assertSyncCommandAccepted(await syncApi.perform({ type: "cancelProject", projectKey }));
      await loadSnapshot();
      if (cachedSnapshot) emitSnapshot();
      return;
    }

    if (intent.type === "syncProject" || intent.type === "retryProject") {
      if (cachedSnapshot === null) {
        await loadSnapshot();
      }
      const currentSnapshot = cachedSnapshot!;
      if (currentSnapshot.activity !== "idle" || currentSnapshot.projectPaused ||
          (currentSnapshot.condition !== "normal" && currentSnapshot.condition !== "pausedGlobally")) return;
      const syncingSnapshot: ProjectDetailsSnapshot = {
        ...currentSnapshot,
        activity: "syncing",
        activeMode: null,
        cancelable: true,
        progress: { kind: "indeterminate", stage: "Synchronizing…" },
      };
      reader.invalidate();
      cachedSnapshot = syncingSnapshot;
      emitSnapshot();
      const result = await syncApi.perform(intent.type === "retryProject"
        ? { type: "retryProject", projectKey }
        : intent.mode ? { type: "runProject", projectKey, mode: intent.mode } : {
            type: "requestSync",
            projectKey,
          });
      assertSyncCommandAccepted(result);
      observeSyncCompletion(result, onSyncCompleted);
      await loadSnapshot();
      if (cachedSnapshot) emitSnapshot();
      return;
    }

    const command = mapIntent(intent);
    if (command === null) return;

    reader.invalidate();
    await api.perform(projectKey, command);
    await loadSnapshot();
    if (cachedSnapshot) emitSnapshot();
  }

  return {
    async getSnapshot() {
      return loadSnapshot();
    },

    async perform(intent, onSyncCompleted) {
      const controlKey = intent.type === "cancelRun" || intent.type === "retryProject" || intent.type === "syncProject" ? `${projectKey}:${intent.type === "cancelRun" ? "cancel" : "run"}` : null;
      if (controlKey !== null && pendingControls.has(controlKey)) return;
      if (controlKey !== null) pendingControls.add(controlKey);
      try { await performIntent(intent, onSyncCompleted); }
      catch (error) {
        try { await loadSnapshot(); emitSnapshot(); } catch { /* Retain known state until refresh succeeds. */ }
        throw error;
      }
      finally { if (controlKey !== null) pendingControls.delete(controlKey); }
    },

    subscribe(listener) {
      listeners.add(listener);
      updateRefresh();
      return () => { listeners.delete(listener); updateRefresh(); };
    },
  };
}
import { assertSyncCommandAccepted } from "../../services/sync-recovery";
