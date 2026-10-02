import type { FrontendService, SnapshotChangedEvent } from "../../services";
import type { SyncMode } from "../../components";
import type {
  LatestRun,
  ProjectActivity,
  ProjectCondition,
  ProjectProgress,
} from "../projects";

export type { SyncMode } from "../../components";
export type {
  LatestRun,
  PageCounts,
  ProjectActivity,
  ProjectCondition,
  ProjectProgress,
  RunOutcome,
} from "../projects";
export type DashboardConnection = "connected" | "disconnected";
export type DashboardBackground = "running" | "paused" | "unableToStart";
export type DashboardStorage = "available" | "unavailable";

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

export type DashboardEvent = SnapshotChangedEvent<DashboardSnapshot>;

export type DashboardService = FrontendService<
  DashboardSnapshot,
  DashboardIntent,
  DashboardEvent
>;
