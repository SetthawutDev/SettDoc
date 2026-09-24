import type { SyncMode } from "../../components";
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

export interface ProjectTreeNode {
  key: string;
  name: string;
  kind: "folder" | "markdown";
  children?: readonly ProjectTreeNode[];
}

export interface ProjectDetailsSnapshot {
  projectKey: string;
  title: string;
  notionRootUrl: string;
  localPath: string;
  activity: ProjectActivity;
  condition: ProjectCondition;
  progress?: ProjectProgress;
  latestRun?: LatestRun;
  cancelable?: boolean;
  tree: readonly ProjectTreeNode[];
}

export type ProjectDetailsIntent =
  | { type: "copyPath" }
  | { type: "openFolder" }
  | { type: "revealFile"; nodeKey: string }
  | { type: "syncProject"; mode: SyncMode }
  | { type: "pauseProject" }
  | { type: "resumeProject" }
  | { type: "viewProgress" }
  | { type: "cancelRun" }
  | { type: "retryProject" }
  | { type: "reviewConflict" }
  | { type: "removeProject" };

export type ProjectDetailsEvent = SnapshotChangedEvent<ProjectDetailsSnapshot>;

export type ProjectDetailsService = FrontendService<
  ProjectDetailsSnapshot,
  ProjectDetailsIntent,
  ProjectDetailsEvent
>;
