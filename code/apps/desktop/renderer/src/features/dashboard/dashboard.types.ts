import type { FrontendService } from "../../services";
import type { SyncMode } from "../../components";

export type { SyncMode } from "../../components";
export type DashboardConnection = "connected" | "disconnected";
export type DashboardBackground = "running" | "paused" | "unableToStart";
export type DashboardStorage = "available" | "unavailable";
export type ProjectActivity = "idle" | "queued" | "syncing" | "canceling";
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

export interface DashboardProject {
  key: string;
  title: string;
  localPath: string;
  activity: ProjectActivity;
  condition: ProjectCondition;
  progress?: ProjectProgress;
  latestRun?: LatestRun;
  cancelable?: boolean;
}

export interface DashboardSnapshot {
  connection: DashboardConnection;
  background: DashboardBackground;
  storage: DashboardStorage;
  projects: readonly DashboardProject[];
}

export type DashboardIntent =
  | { type: "addProject" }
  | { type: "openSettings" }
  | { type: "syncAll"; mode: SyncMode }
  | { type: "openProject"; projectKey: string }
  | { type: "openFolder"; projectKey: string }
  | { type: "copyPath"; projectKey: string }
  | { type: "syncProject"; projectKey: string; mode: SyncMode }
  | { type: "pauseProject"; projectKey: string }
  | { type: "resumeProject"; projectKey: string }
  | { type: "viewProgress"; projectKey: string }
  | { type: "cancelRun"; projectKey: string }
  | { type: "retryProject"; projectKey: string }
  | { type: "reviewConflict"; projectKey: string };

export interface DashboardEvent {
  type: "snapshotChanged";
  snapshot: DashboardSnapshot;
}

export type DashboardService = FrontendService<
  DashboardSnapshot,
  DashboardIntent,
  DashboardEvent
>;
