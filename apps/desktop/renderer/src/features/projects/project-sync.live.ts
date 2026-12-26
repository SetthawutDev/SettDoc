/*
 * Purpose: Adapts the approved desktop bridge into projects view state and user actions; privileged work stays behind IPC.
 * Used by:
 *   - apps/desktop/renderer/src/features/projects/index.ts
 *   - apps/desktop/renderer/src/features/projects/project-sync.live.test.ts
 *   - apps/desktop/renderer/src/features/projects/sync-mode.test.tsx
 */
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

export function mapDesktopProjectSyncSnapshot(
  snapshot: DocNestDesktopSyncSnapshot,
): LiveProjectSyncSnapshot {
  return {
    ...(snapshot.maintenance ? { maintenance: snapshot.maintenance } : {}),
    activity: snapshot.activity,
    cancelable: snapshot.activity === "syncing",
    activeMode: snapshot.activeMode,
    latestRun: snapshot.latestRun === null
      ? undefined
      : {
          outcome: snapshot.latestRun.outcome,
          ...(snapshot.latestRun.startedAt ? { startedAt: snapshot.latestRun.startedAt } : {}),
          ...(snapshot.latestRun.mode ? { mode: snapshot.latestRun.mode } : {}),
          when: snapshot.latestRun.completedAt,
          counts: {
            successful: snapshot.latestRun.counts.successful,
            skipped: snapshot.latestRun.counts.skipped,
            failed: snapshot.latestRun.counts.failed,
          },
          issues: snapshot.latestRun.issues,
          issueCount: snapshot.latestRun.issueCount,
          retryAvailable: snapshot.latestRun.retryAvailable,
        },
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
}): ProjectCondition {
  if (input.storage === "unavailable") return "storageUnavailable";
  if (input.connection === "disconnected") return "offline";
  if (input.background === "paused") return "pausedGlobally";
  if (input.paused) return "pausedProject";
  return "normal";
}

// A slower request may finish after a command or a newer refresh. Only the
// newest read may replace the cache; older callers receive the current state.
export function createSnapshotReader<T>(fetch: () => Promise<T>, current: () => T | null, apply: (snapshot: T) => void) {
  let revision = 0;
  let latest: Promise<T> | undefined;
  return {
    invalidate() { revision += 1; latest = undefined; },
    read(): Promise<T> {
      const version = ++revision;
      const pending: Promise<T> = fetch().then((snapshot) => {
        if (version !== revision) return latest ?? current() ?? snapshot;
        apply(snapshot);
        return snapshot;
      });
      latest = pending;
      return pending;
    },
  };
}
