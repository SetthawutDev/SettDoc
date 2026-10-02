import type {
  LiveProjectSyncSnapshot,
  ProjectCondition,
} from "./project-sync.types";

export type DesktopSyncApi = NonNullable<Window["docnest"]>["sync"];

// Snapshot IPC has no push channel. Refresh only subscribed, active screens.
export function createProjectSyncRefresh(refresh: () => Promise<void>) {
  let timer: ReturnType<typeof setInterval> | undefined;
  let refreshing = false;
  return {
    setActive(active: boolean) {
      if (!active) {
        if (timer !== undefined) clearInterval(timer);
        timer = undefined;
      } else if (timer === undefined) {
        timer = setInterval(async () => {
          if (refreshing) return;
          refreshing = true;
          try { await refresh(); } catch { /* Keep the last safe snapshot. */ }
          finally { refreshing = false; }
        }, 1000);
      }
    },
  };
}
type SyncMode = "incremental" | "refreshHierarchy" | "full";

export function toDesktopSyncMode(mode: SyncMode) {
  return mode === "refreshHierarchy"
    ? "refresh_hierarchy"
    : mode;
}

export function mapDesktopProjectSyncSnapshot(
  snapshot: DocNestDesktopSyncSnapshot,
  hasUnresolvedConflict = false,
): LiveProjectSyncSnapshot {
  return {
    activity: snapshot.activity,
    cancelable: snapshot.activity === "syncing",
    activeMode: snapshot.activeMode,
    latestRun: snapshot.latestRun === null
      ? undefined
      : {
          outcome: snapshot.latestRun.outcome,
          when: snapshot.latestRun.completedAt,
          counts: {
            successful: snapshot.latestRun.counts.successful,
            skipped: snapshot.latestRun.counts.skipped,
            failed: snapshot.latestRun.counts.failed,
          },
          retryAvailable: snapshot.latestRun.retryAvailable,
        },
    hasConflict: hasUnresolvedConflict,
    progress: snapshot.activity === "idle"
      ? undefined
      : snapshot.progress && "total" in snapshot.progress
        ? { kind: "determinate", ...snapshot.progress }
        : { kind: "indeterminate", stage: snapshot.progress?.stage ??
            (snapshot.activity === "canceling" ? "Canceling…" : "Discovering pages…") },
  };
}

export function resolveLiveProjectCondition(input: {
  storage: "available" | "unavailable";
  connection: "connected" | "disconnected";
  background: "running" | "paused";
  paused: boolean;
  hasConflict: boolean;
}): ProjectCondition {
  if (input.storage === "unavailable") return "storageUnavailable";
  if (input.connection === "disconnected") return "offline";
  if (input.hasConflict) return "conflict";
  if (input.background === "paused") return "pausedGlobally";
  if (input.paused) return "pausedProject";
  return "normal";
}
