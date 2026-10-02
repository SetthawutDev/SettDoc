import type { SyncMode } from "../../components";
import type { FrontendService, SnapshotChangedEvent } from "../../services";
import type {
  LatestRun,
  ProjectActivity,
  ProjectCondition,
  ProjectProgress,
} from "../projects";

export interface DetailedProgressSnapshot {
  projectName: string;
  requestedMode: SyncMode;
  activity: ProjectActivity;
  condition: ProjectCondition;
  elapsedTime: string;
  progress?: ProjectProgress;
  latestRun?: LatestRun;
  cancelable?: boolean;
}

export type DetailedProgressIntent = { type: "cancelRun" } | { type: "retryRun" };

export type DetailedProgressEvent = SnapshotChangedEvent<DetailedProgressSnapshot>;

export type DetailedProgressService = FrontendService<
  DetailedProgressSnapshot,
  DetailedProgressIntent,
  DetailedProgressEvent
>;
