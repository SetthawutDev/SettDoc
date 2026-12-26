/*
 * Purpose: Adapts the approved desktop bridge into dashboard view state and user actions; privileged work stays behind IPC.
 * Used by:
 *   - apps/desktop/renderer/src/app/interaction-hardening.test.tsx
 *   - apps/desktop/renderer/src/app/rel04-feedback.test.tsx
 *   - apps/desktop/renderer/src/app/routine-feedback.test.tsx
 *   - apps/desktop/renderer/src/app/ui-recovery.test.tsx
 *   - apps/desktop/renderer/src/components/rel03-recovery.test.tsx
 *   - apps/desktop/renderer/src/features/dashboard/dashboard.live.test.ts
 *   - apps/desktop/renderer/src/features/dashboard/index.ts
 *   - apps/desktop/renderer/src/features/projects/project-sync-status.test.tsx
 *   - apps/desktop/renderer/src/features/projects/r05-live.test.ts
 *   - apps/desktop/renderer/src/features/projects/sync-mode.test.tsx
 */
import { canManuallySyncDashboard, canManuallySyncProject } from "./manual-sync";
import { assertSyncCommandAccepted, SyncCommandRejection } from "../../services/sync-recovery";
import { observeSyncCompletion, type SyncCompletionObserver } from "../../services/sync-feedback";
import type {
  DashboardIntent,
  DashboardService,
  DashboardSnapshot,
} from "./dashboard.types";
import {
  createProjectSyncRefresh,
  createSnapshotReader,
  mapDesktopProjectSyncSnapshot,
  resolveLiveProjectCondition,
  type DesktopSyncApi,
} from "../projects";

export type DesktopDashboardApi = NonNullable<Window["docnest"]>["dashboard"];

export function mapDesktopDashboardSnapshot(
  snapshot: DocNestDesktopDashboardSnapshot,
): DashboardSnapshot {
  return {
    connection: snapshot.connection,
    background: snapshot.background,
    storage: snapshot.storage,
    projects: snapshot.projects.map((project) => ({
      key: project.projectKey,
      title: project.title,
      localPath: project.localPath ?? "Not configured",
      activity: "idle",
      ...(project.paused ? { projectPaused: true } : {}),
      condition: resolveLiveProjectCondition({
        storage: snapshot.storage,
        connection: snapshot.connection,
        background: snapshot.background,
        paused: project.paused,

      }),
    })),
  };
}

function mapIntent(intent: DashboardIntent): DocNestDesktopDashboardCommand | null {
  switch (intent.type) {
    case "copyPath":
      return { type: "copyProjectPath", projectKey: intent.projectKey };
    case "openFolder":
      return { type: "openProjectFolder", projectKey: intent.projectKey };
    case "pauseProject":
      return {
        type: "setProjectPause",
        projectKey: intent.projectKey,
        paused: true,
      };
    case "resumeProject":
      return {
        type: "setProjectPause",
        projectKey: intent.projectKey,
        paused: false,
      };
    case "addProject":
    case "openSettings":
    case "openProject":
    case "syncAll":
    case "syncProject":
    case "viewProgress":
    case "cancelRun":
    case "retryProject":
      return null;
  }
}

export function createDashboardLiveService(
  api: DesktopDashboardApi,
  syncApi: DesktopSyncApi,
): DashboardService {
  let cachedSnapshot: DashboardSnapshot | null = null;
  const pendingControls = new Set<string>();
  const listeners = new Set<Parameters<DashboardService["subscribe"]>[0]>();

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

  async function mergeSyncState(snapshot: DocNestDesktopDashboardSnapshot) {
    const base = mapDesktopDashboardSnapshot(snapshot);
    const syncSnapshots = await Promise.all(
      snapshot.projects.map((project) => syncApi.getSnapshot(project.projectKey)),
    );
    return {
      ...base,
      projects: base.projects.map((project, index) => {
        const desktopProject = snapshot.projects[index];
        const sync = mapDesktopProjectSyncSnapshot(syncSnapshots[index]);
        return {
          ...project,
          activity: sync.activity,
          ...(sync.maintenance ? { maintenance: sync.maintenance } : {}),
          cancelable: sync.cancelable,
          activeMode: sync.activeMode,
          condition: resolveLiveProjectCondition({
            storage: snapshot.storage,
            connection: snapshot.connection,
            background: snapshot.background,
            paused: desktopProject.paused,
          }),
          ...(sync.latestRun !== undefined ? { latestRun: sync.latestRun } : {}),
          ...(sync.progress !== undefined ? { progress: sync.progress } : {}),
        };
      }),
    };
  }

  const reader = createSnapshotReader(
    async () => mergeSyncState(await api.getSnapshot()),
    () => cachedSnapshot,
    (snapshot) => { cachedSnapshot = snapshot; updateRefresh(); },
  );
  const loadSnapshot = () => reader.read();

  function emitProjectSyncing(projectKey: string) {
    if (cachedSnapshot === null) return;
    reader.invalidate();
    cachedSnapshot = {
      ...cachedSnapshot,
      projects: cachedSnapshot.projects.map((project) => (
        project.key === projectKey
          ? {
              ...project,
              activity: "syncing",
              activeMode: null,
              cancelable: true,
              progress: { kind: "indeterminate", stage: "Synchronizing…" },
            }
          : project
      )),
    };
    if (cachedSnapshot) emitSnapshot();
  }

  async function performIntent(intent: DashboardIntent, onSyncCompleted?: SyncCompletionObserver) {
    if (intent.type === "cancelRun") {
      assertSyncCommandAccepted(await syncApi.perform({ type: "cancelProject", projectKey: intent.projectKey }));
      await loadSnapshot();
      if (cachedSnapshot) emitSnapshot();
      return;
    }

    if (intent.type === "syncProject" || intent.type === "retryProject") {
      if (cachedSnapshot === null) await loadSnapshot();
      const project = cachedSnapshot?.projects.find((item) => item.key === intent.projectKey);
      if (!cachedSnapshot || !canManuallySyncDashboard(cachedSnapshot) || !project || !canManuallySyncProject(project)) return;
      emitProjectSyncing(intent.projectKey);
      const result = await syncApi.perform(intent.type === "retryProject"
        ? { type: "retryProject", projectKey: intent.projectKey }
        : intent.mode ? { type: "runProject", projectKey: intent.projectKey, mode: intent.mode } : {
            type: "requestSync",
            projectKey: intent.projectKey,
          });
      assertSyncCommandAccepted(result);
      observeSyncCompletion(result, onSyncCompleted);
      await loadSnapshot();
      if (cachedSnapshot) emitSnapshot();
      return;
    }

    if (intent.type === "syncAll") {
      if (cachedSnapshot === null) {
        await loadSnapshot();
      }
      const currentSnapshot = cachedSnapshot!;
      if (!canManuallySyncDashboard(currentSnapshot)) return;
      const projectKeys = currentSnapshot.projects
        .filter(canManuallySyncProject)
        .map((project) => project.key);
      let rejection: SyncCommandRejection | undefined;
      for (const projectKey of projectKeys) {
        const project = cachedSnapshot?.projects.find((item) => item.key === projectKey);
        if (!cachedSnapshot || !canManuallySyncDashboard(cachedSnapshot)) break;
        if (!project || !canManuallySyncProject(project) || pendingControls.has(`${projectKey}:run`)) continue;
        emitProjectSyncing(projectKey);
        const result = await syncApi.perform({
          type: "requestSync",
          projectKey,
        });
        try { assertSyncCommandAccepted(result); observeSyncCompletion(result, onSyncCompleted); }
        catch (error) {
          if (!(error instanceof SyncCommandRejection)) throw error;
          rejection ??= error;
        }
        try { await loadSnapshot(); if (cachedSnapshot) emitSnapshot(); }
        catch (error) { throw rejection ?? error; }
      }
      try { await loadSnapshot(); if (cachedSnapshot) emitSnapshot(); }
      catch (error) { throw rejection ?? error; }
      if (rejection) throw rejection;
      return;
    }

    const command = mapIntent(intent);
    if (command === null) return;

    reader.invalidate();
    await api.perform(command);
    await loadSnapshot();
    if (cachedSnapshot) emitSnapshot();
  }

  return {
    async getSnapshot() {
      return loadSnapshot();
    },

    async perform(intent, onSyncCompleted) {
      const controlKey = intent.type === "cancelRun" || intent.type === "retryProject" || intent.type === "syncProject" || intent.type === "syncAll" ? ("projectKey" in intent ? `${intent.projectKey}:${intent.type === "cancelRun" ? "cancel" : "run"}` : "syncAll") : null;
      if (controlKey !== null && (pendingControls.has(controlKey) || ((intent.type === "syncProject" || intent.type === "retryProject") && pendingControls.has("syncAll")))) return;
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
