/*
 * Purpose: Defines compile-time dashboard shapes so adapters and presentation share an explicit contract.
 * Used by:
 *   - apps/desktop/renderer/src/components/automatic-sync-countdown-qa.test.tsx
 *   - apps/desktop/renderer/src/features/dashboard/Dashboard.tsx
 *   - apps/desktop/renderer/src/features/dashboard/DashboardController.tsx
 *   - apps/desktop/renderer/src/features/dashboard/ProjectCard.tsx
 *   - apps/desktop/renderer/src/features/dashboard/dashboard-loading.test.tsx
 *   - apps/desktop/renderer/src/features/dashboard/dashboard.live.test.ts
 *   - apps/desktop/renderer/src/features/dashboard/dashboard.live.ts
 *   - apps/desktop/renderer/src/features/dashboard/dashboard.mock.ts
 *   - apps/desktop/renderer/src/features/dashboard/dashboard.test.tsx
 *   - apps/desktop/renderer/src/features/dashboard/index.ts
 *   - apps/desktop/renderer/src/features/dashboard/manual-sync.ts
 *   - apps/desktop/renderer/src/features/dashboard/project-card-feedback.test.tsx
 */
import type { SyncMode } from "../projects/sync-mode";
import type { FrontendService, SnapshotChangedEvent } from "../../services";
import type {
  LatestRun,
  ProjectActivity,
  ProjectCondition,
  ProjectProgress,
} from "../projects";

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
  maintenance?: DocNestSyncMaintenance;
  key: string;
  title: string;
  localPath: string;
  activity: ProjectActivity;
  activeMode?: SyncMode | null;
  condition: ProjectCondition;
  projectPaused?: boolean;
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
  | { type: "syncAll" }
  | { type: "openProject"; projectKey: string }
  | { type: "openFolder"; projectKey: string }
  | { type: "copyPath"; projectKey: string }
  | { type: "syncProject"; projectKey: string; mode?: SyncMode }
  | { type: "pauseProject"; projectKey: string }
  | { type: "resumeProject"; projectKey: string }
  | { type: "viewProgress"; projectKey: string }
  | { type: "cancelRun"; projectKey: string }
  | { type: "retryProject"; projectKey: string };

export type DashboardEvent = SnapshotChangedEvent<DashboardSnapshot>;

export type DashboardService = FrontendService<
  DashboardSnapshot,
  DashboardIntent,
  DashboardEvent
>;
