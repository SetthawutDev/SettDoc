/*
 * Purpose: Defines compile-time detailed progress shapes so adapters and presentation share an explicit contract.
 * Used by:
 *   - apps/desktop/renderer/src/features/detailed-progress/DetailedProgress.tsx
 *   - apps/desktop/renderer/src/features/detailed-progress/DetailedProgressController.tsx
 *   - apps/desktop/renderer/src/features/detailed-progress/detailed-progress.live.ts
 *   - apps/desktop/renderer/src/features/detailed-progress/detailed-progress.mock.ts
 *   - apps/desktop/renderer/src/features/detailed-progress/detailed-progress.test.tsx
 *   - apps/desktop/renderer/src/features/detailed-progress/index.ts
 */
import type { SyncMode } from "../projects/sync-mode";
import type { FrontendService, SnapshotChangedEvent } from "../../services";
import type {
  LatestRun,
  ProjectActivity,
  ProjectCondition,
  ProjectProgress,
} from "../projects";

export interface DetailedProgressSnapshot {
  projectKey?: string;
  maintenance?: DocNestSyncMaintenance;
  projectName: string;
  activity: ProjectActivity;
  activeMode?: SyncMode | null;
  condition: ProjectCondition;
  projectPaused?: boolean;
  elapsedTime: string;
  progress?: ProjectProgress;
  latestRun?: LatestRun;
  cancelable?: boolean;
}

export type DetailedProgressIntent = { type: "cancelRun" } | { type: "retryRun" } | { type: "resumeProject" } | { type: "openFolder" };

export type DetailedProgressEvent = SnapshotChangedEvent<DetailedProgressSnapshot>;

export type DetailedProgressService = FrontendService<
  DetailedProgressSnapshot,
  DetailedProgressIntent,
  DetailedProgressEvent
>;
