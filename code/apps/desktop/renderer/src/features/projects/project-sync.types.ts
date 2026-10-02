export type ProjectActivity = "idle" | "queued" | "syncing" | "canceling";

export interface LiveProjectSyncSnapshot {
  activity: DocNestDesktopSyncSnapshot["activity"];
  latestRun?: LatestRun;
  hasConflict: boolean;
  progress?: ProjectProgress;
  cancelable: boolean;
  activeMode: DocNestDesktopSyncSnapshot["activeMode"];
}

export type ProjectCondition =
  | "normal"
  | "pausedProject"
  | "pausedGlobally"
  | "conflict"
  | "offline"
  | "storageUnavailable";

export type RunOutcome = "success" | "partialSuccess" | "failed";

export interface PageCounts {
  successful: number;
  skipped: number;
  failed: number;
}

export interface LatestRun {
  outcome: RunOutcome;
  when: string;
  counts: PageCounts;
  explanation?: string;
  retryAvailable?: boolean;
}

export type ProjectProgress =
  | { kind: "determinate"; completed: number; total: number; stage: string }
  | { kind: "indeterminate"; stage?: string };
