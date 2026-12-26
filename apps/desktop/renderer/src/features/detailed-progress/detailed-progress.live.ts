/*
 * Purpose: Adapts the approved desktop bridge into detailed progress view state and user actions; privileged work stays behind IPC.
 * Used by:
 *   - apps/desktop/renderer/src/app/rel04-feedback.test.tsx
 *   - apps/desktop/renderer/src/components/rel03-recovery.test.tsx
 *   - apps/desktop/renderer/src/features/detailed-progress/detailed-progress.live.test.ts
 *   - apps/desktop/renderer/src/features/detailed-progress/index.ts
 *   - apps/desktop/renderer/src/features/projects/project-sync-status.test.tsx
 *   - apps/desktop/renderer/src/features/projects/r05-live.test.ts
 *   - apps/desktop/renderer/src/features/projects/sync-mode.test.tsx
 */
import {
  createProjectSyncRefresh,
  createSnapshotReader,
  mapDesktopProjectSyncSnapshot,
  resolveLiveProjectCondition,
  type DesktopSyncApi,
} from "../projects";
import type { DesktopProjectDetailsApi } from "../project-details/project-details.live";
import type { DetailedProgressService, DetailedProgressSnapshot } from "./detailed-progress.types";
import { observeSyncCompletion } from "../../services/sync-feedback";

function elapsed(startedAt: string | null | undefined, endedAt: string | number) {
  const start = Date.parse(startedAt ?? "");
  const end = typeof endedAt === "number" ? endedAt : Date.parse(endedAt);
  const seconds = Number.isFinite(start) && Number.isFinite(end)
    ? Math.max(0, Math.floor((end - start) / 1000)) : 0;
  const pad = (value: number) => String(value).padStart(2, "0");
  return seconds >= 3600
    ? `${pad(Math.floor(seconds / 3600))}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`
    : `${pad(Math.floor(seconds / 60))}:${pad(seconds % 60)}`;
}

export function mapDetailedProgressSnapshot(
  project: DocNestDesktopProjectDetailsSnapshot,
  snapshot: DocNestDesktopSyncSnapshot,
  now = Date.now(),
): DetailedProgressSnapshot {
  const sync = mapDesktopProjectSyncSnapshot(snapshot);
  return {
    projectName: project.title,
    projectKey: project.projectKey,
    activity: sync.activity,
    ...(sync.maintenance ? { maintenance: sync.maintenance } : {}),
    activeMode: sync.activeMode,
    ...(project.paused ? { projectPaused: true } : {}),
    condition: resolveLiveProjectCondition(project),
    elapsedTime: snapshot.activity === "idle"
      ? elapsed(snapshot.latestRun?.startedAt, snapshot.latestRun?.completedAt ?? now)
      : elapsed(snapshot.startedAt, now),
    progress: sync.progress,
    latestRun: sync.latestRun,
    cancelable: sync.cancelable,
  };
}

export function createDetailedProgressLiveService(
  projectKey: string,
  api: DesktopProjectDetailsApi,
  syncApi: DesktopSyncApi,
): DetailedProgressService {
  let cached: DetailedProgressSnapshot | null = null;
  const pendingCommands = new Set<string>();
  const listeners = new Set<Parameters<DetailedProgressService["subscribe"]>[0]>();
  const refresh = createProjectSyncRefresh(async () => {
    await loadSnapshot();
    emit();
  });
  function updateRefresh() {
    refresh.setActive(listeners.size > 0);
  }
  function emit() {
    updateRefresh();
    if (cached) for (const listener of listeners) listener({ type: "snapshotChanged", snapshot: cached });
  }
  const reader = createSnapshotReader(async () => {
    const [project, sync] = await Promise.all([api.getSnapshot(projectKey), syncApi.getSnapshot(projectKey)]);
    const snapshot = mapDetailedProgressSnapshot(project, sync);
    if (pendingCommands.has("cancelRun")) snapshot.cancelable = false;
    if (pendingCommands.size > 0 && snapshot.activity === "idle" && snapshot.latestRun) {
      snapshot.latestRun = { ...snapshot.latestRun, retryAvailable: false };
    }
    return snapshot;
  }, () => cached, (snapshot) => { cached = snapshot; updateRefresh(); });
  const loadSnapshot = () => reader.read();

  return {
    getSnapshot: loadSnapshot,
    async perform(intent, onSyncCompleted) {
      if (pendingCommands.has(intent.type)) return;
      pendingCommands.add(intent.type);
      let commandError: unknown;
      try {
        if (cached === null) await loadSnapshot();
        if (intent.type === "openFolder" || intent.type === "resumeProject") {
          await api.perform(projectKey, intent.type === "openFolder" ? { type: "openProjectFolder" } : { type: "setProjectPause", paused: false });
          return;
        }
        reader.invalidate();
        cached = {
          ...cached!,
          activity: intent.type === "cancelRun" ? "canceling" : "syncing",
          activeMode: intent.type === "cancelRun" ? cached!.activeMode : null,
          cancelable: intent.type !== "cancelRun",
          progress: intent.type === "cancelRun"
            ? { ...(cached!.progress ?? { kind: "indeterminate" }), stage: "Canceling…" }
            : { kind: "indeterminate", stage: "Synchronizing pages…" },
        };
        emit();
        const result = await syncApi.perform({ type: intent.type === "cancelRun" ? "cancelProject" : "retryProject", projectKey });
        assertSyncCommandAccepted(result);
        if (intent.type === "retryRun") observeSyncCompletion(result, onSyncCompleted);
      } catch (error) {
        commandError = error;
        throw error;
      } finally {
        pendingCommands.delete(intent.type);
        try { await loadSnapshot(); emit(); }
        catch (error) { if (!commandError) throw error; }
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      updateRefresh();
      return () => { listeners.delete(listener); updateRefresh(); };
    },
  };
}
import { assertSyncCommandAccepted } from "../../services/sync-recovery";
