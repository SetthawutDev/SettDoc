export type ProjectActivity = "idle" | "queued" | "syncing" | "canceling";

export interface LiveProjectSyncSnapshot {
  activity: DocNestDesktopSyncSnapshot["activity"];
  latestRun?: LatestRun;
  progress?: ProjectProgress;
  cancelable: boolean;
  activeMode: DocNestDesktopSyncSnapshot["activeMode"];
}

export type ProjectCondition =
  | "normal"
  | "pausedProject"
  | "pausedGlobally"
  | "offline"
  | "storageUnavailable";

export type RunOutcome = "success" | "partialSuccess" | "failed" | "canceled";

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
  issues?: DocNestSyncIssue[];
  issueCount?: number;
  retryAvailable?: boolean;
}

export type ProjectProgress =
  | { kind: "determinate"; completed: number; total: number; stage: string }
  | { kind: "indeterminate"; stage?: string };
