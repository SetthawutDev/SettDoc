import type { SyncMode } from "../../components";
import type { FrontendService } from "../../services";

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

export interface ProjectDetailsEvent {
  type: "snapshotChanged";
  snapshot: ProjectDetailsSnapshot;
}

export type ProjectDetailsService = FrontendService<
  ProjectDetailsSnapshot,
  ProjectDetailsIntent,
  ProjectDetailsEvent
>;
