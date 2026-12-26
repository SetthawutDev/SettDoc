/*
 * Purpose: Defines compile-time projects shapes so adapters and presentation share an explicit contract.
 * Used by:
 *   - apps/desktop/renderer/src/features/projects/ProjectSyncStatus.tsx
 *   - apps/desktop/renderer/src/features/projects/index.ts
 *   - apps/desktop/renderer/src/features/projects/manual-sync-reason.ts
 *   - apps/desktop/renderer/src/features/projects/project-sync-status.test.tsx
 *   - apps/desktop/renderer/src/features/projects/project-sync.live.ts
 *   - apps/desktop/renderer/src/features/projects/sync-mode.test.tsx
 *   - apps/desktop/renderer/src/services/sync-feedback.ts
 */
import type { SyncMode } from "./sync-mode";

export type ProjectActivity = "idle" | "queued" | "syncing" | "canceling";

export interface LiveProjectSyncSnapshot {
  maintenance?: DocNestSyncMaintenance;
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
  startedAt?: string;
  mode?: SyncMode;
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
