import type {
  LatestRun,
  ProjectActivity,
  ProjectCondition,
  ProjectProgress,
} from "./project-sync.types";

export type DesktopSyncApi = NonNullable<Window["docnest"]>["sync"];
type SyncMode = "incremental" | "refreshHierarchy" | "full";

export function toDesktopSyncMode(mode: SyncMode) {
  return mode === "refreshHierarchy"
    ? "refresh_hierarchy"
    : mode;
}

interface LiveProjectSyncSnapshot {
  activity: ProjectActivity;
  latestRun?: LatestRun;
  hasConflict: boolean;
  progress?: ProjectProgress;
}

export function mapDesktopProjectSyncSnapshot(
  snapshot: DocNestDesktopSyncSnapshot,
): LiveProjectSyncSnapshot {
  return {
    activity: snapshot.activity,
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
        },
    hasConflict: snapshot.latestRun?.hasConflict === true,
    progress: snapshot.activity === "syncing"
      ? { kind: "indeterminate", stage: "Synchronizing…" }
      : undefined,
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
