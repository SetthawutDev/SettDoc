import {
  createProjectSyncRefresh,
  mapDesktopProjectSyncSnapshot,
  resolveLiveProjectCondition,
  type DesktopSyncApi,
} from "../projects";
import type { DesktopProjectDetailsApi } from "../project-details/project-details.live";
import type { DetailedProgressService, DetailedProgressSnapshot } from "./detailed-progress.types";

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
  const sync = mapDesktopProjectSyncSnapshot(snapshot, project.hasUnresolvedConflict === true);
  const mode = snapshot.activeMode ?? snapshot.latestRun?.mode ?? "incremental";
  return {
    projectName: project.title,
    requestedMode: mode === "refresh_hierarchy" ? "refreshHierarchy" : mode,
    activity: sync.activity,
    condition: resolveLiveProjectCondition({ ...project, hasConflict: sync.hasConflict }),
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
  let performing = false;
  const listeners = new Set<Parameters<DetailedProgressService["subscribe"]>[0]>();
  const refresh = createProjectSyncRefresh(async () => {
    await loadSnapshot();
    emit();
  });
  function updateRefresh() {
    refresh.setActive(listeners.size > 0 && cached !== null && cached.activity !== "idle");
  }
  function emit() {
    updateRefresh();
    if (cached) for (const listener of listeners) listener({ type: "snapshotChanged", snapshot: cached });
  }
  async function loadSnapshot() {
    const [project, sync] = await Promise.all([api.getSnapshot(projectKey), syncApi.getSnapshot(projectKey)]);
    cached = mapDetailedProgressSnapshot(project, sync);
    if (performing) cached.cancelable = false;
    if (performing && cached.activity === "idle" && cached.latestRun) {
      cached.latestRun = { ...cached.latestRun, retryAvailable: false };
    }
    updateRefresh();
    return cached;
  }
  return {
    getSnapshot: loadSnapshot,
    async perform(intent) {
      if (performing) return;
      performing = true;
      try {
        if (cached === null) await loadSnapshot();
        cached = {
          ...cached!,
          activity: intent.type === "cancelRun" ? "canceling" : "syncing",
          cancelable: false,
          progress: intent.type === "cancelRun"
            ? { ...(cached!.progress ?? { kind: "indeterminate" }), stage: "Canceling…" }
            : { kind: "indeterminate", stage: "Synchronizing pages…" },
        };
        emit();
        await syncApi.perform({ type: intent.type === "cancelRun" ? "cancelProject" : "retryProject", projectKey });
      } finally {
        performing = false;
        await loadSnapshot();
        emit();
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      updateRefresh();
      return () => { listeners.delete(listener); updateRefresh(); };
    },
  };
}
