/*
 * Purpose: Defines compile-time project details shapes so adapters and presentation share an explicit contract.
 * Used by:
 *   - apps/desktop/renderer/src/features/project-details/ProjectDetails.tsx
 *   - apps/desktop/renderer/src/features/project-details/ProjectDetailsController.tsx
 *   - apps/desktop/renderer/src/features/project-details/ProjectTree.tsx
 *   - apps/desktop/renderer/src/features/project-details/index.ts
 *   - apps/desktop/renderer/src/features/project-details/project-details.live.test.ts
 *   - apps/desktop/renderer/src/features/project-details/project-details.live.ts
 *   - apps/desktop/renderer/src/features/project-details/project-details.mock.ts
 *   - apps/desktop/renderer/src/features/project-details/project-details.test.tsx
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

export interface ProjectTreeNode {
  key: string;
  name: string;
  kind: "folder" | "markdown";
  children?: readonly ProjectTreeNode[];
}

export interface ProjectDetailsSnapshot {
  maintenance?: DocNestSyncMaintenance;
  projectKey: string;
  title: string;
  notionRootUrl: string;
  localPath: string;
  activity: ProjectActivity;
  activeMode?: SyncMode | null;
  condition: ProjectCondition;
  projectPaused?: boolean;
  progress?: ProjectProgress;
  latestRun?: LatestRun;
  cancelable?: boolean;
  tree: readonly ProjectTreeNode[];
}

export type ProjectDetailsIntent =
  | { type: "copyPath" }
  | { type: "openFolder" }
  | { type: "revealFile"; nodeKey: string }
  | { type: "syncProject"; mode?: SyncMode }
  | { type: "pauseProject" }
  | { type: "resumeProject" }
  | { type: "viewProgress" }
  | { type: "cancelRun" }
  | { type: "retryProject" }
  | { type: "removeProject" };

export type ProjectDetailsEvent = SnapshotChangedEvent<ProjectDetailsSnapshot>;

export type ProjectDetailsService = FrontendService<
  ProjectDetailsSnapshot,
  ProjectDetailsIntent,
  ProjectDetailsEvent
>;
