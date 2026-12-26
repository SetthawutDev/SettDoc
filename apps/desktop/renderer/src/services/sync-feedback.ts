/*
 * Purpose: Presents sync feedback behavior and translates user interaction through the renderer's typed service boundary.
 * Used by:
 *   - apps/desktop/renderer/src/features/dashboard/DashboardController.tsx
 *   - apps/desktop/renderer/src/features/dashboard/dashboard.live.ts
 *   - apps/desktop/renderer/src/features/detailed-progress/DetailedProgressController.tsx
 *   - apps/desktop/renderer/src/features/detailed-progress/detailed-progress.live.ts
 *   - apps/desktop/renderer/src/features/project-details/ProjectDetailsController.tsx
 *   - apps/desktop/renderer/src/features/project-details/project-details.live.ts
 *   - apps/desktop/renderer/src/services/FrontendService.ts
 *   - apps/desktop/renderer/src/services/sync-feedback.test.ts
 *   - apps/desktop/renderer/src/services/useInteraction.ts
 */
import type { LatestRun, ProjectActivity, ProjectCondition } from "../features/projects/project-sync.types";
import type { SyncMode } from "../features/projects/sync-mode";

export interface SyncFeedbackProject {
  projectKey: string;
  activity: ProjectActivity;
  condition: ProjectCondition;
  latestRun?: LatestRun;
  maintenance?: DocNestSyncMaintenance;
}
export interface AcceptedSyncRun { projectKey: string; startedAt: string; completedAt: string }
export type SyncCompletionObserver = (run: AcceptedSyncRun) => void;
export interface SyncFeedbackAttempt {
  requestedAt: number;
  failedAt?: number;
  allowAutomatic?: boolean;
  acceptedRuns?: AcceptedSyncRun[];
  projects: { projectKey: string; previousStart?: string; previousEnd?: string; minimumMode?: SyncMode }[];
}

// Forward only identity from an existing, clean command reply; never invent a completion.
export function observeSyncCompletion(result: DocNestDesktopSyncCommandResult | undefined, observer?: SyncCompletionObserver) {
  if (!result || "rejection" in result) return;
  const run = result.latestRun;
  if (run?.outcome === "success" && run.startedAt && run.counts.failed === 0 && !(run.issueCount ?? 0)
    && !run.issues?.length && !result.maintenance) {
    try { observer?.({ projectKey: result.projectKey, startedAt: run.startedAt, completedAt: run.completedAt }); }
    catch { /* Feedback evidence must never change synchronization execution. */ }
  }
}

export function syncFeedbackAttempt(projects: readonly SyncFeedbackProject[], minimumMode?: SyncMode): SyncFeedbackAttempt | undefined {
  if (!projects.length) return undefined;
  return { requestedAt: Date.now(), acceptedRuns: [], projects: projects.map(project => ({ projectKey: project.projectKey,
    previousStart: project.latestRun?.startedAt, previousEnd: project.latestRun?.when, minimumMode })) };
}

export function hasRecoveredSync(attempt: SyncFeedbackAttempt, projects: readonly SyncFeedbackProject[]): boolean {
  const rank = { incremental: 0, refresh_hierarchy: 1, full: 2 };
  return attempt.projects.length > 0 && attempt.projects.every(target => {
    const project = projects.find(value => value.projectKey === target.projectKey), run = project?.latestRun;
    if (!project || project.activity !== "idle" || project.maintenance || project.condition === "offline" || project.condition === "storageUnavailable"
      || !run || run.outcome !== "success" || run.counts.failed !== 0 || (run.issueCount ?? 0) > 0 || (run.issues?.length ?? 0) > 0) return false;
    if (run.startedAt === target.previousStart && run.when === target.previousEnd) return false;
    const start = Date.parse(run.startedAt ?? ""), end = Date.parse(run.when), priorEnd = Date.parse(target.previousEnd ?? "");
    const acknowledged = attempt.acceptedRuns?.some(accepted => accepted.projectKey === target.projectKey
      && accepted.startedAt === run.startedAt && accepted.completedAt === run.when);
    if (!acknowledged && attempt.allowAutomatic === false) return false;
    const fence = acknowledged ? attempt.requestedAt : Math.max(attempt.requestedAt, attempt.failedAt ?? attempt.requestedAt);
    // A previous success or a record with ambiguous/missing timing cannot prove recovery.
    if (!Number.isFinite(start) || !Number.isFinite(end)
      || (!acknowledged && (attempt.failedAt === undefined ? start < fence : start <= fence)) || end <= fence
      || end < start || end > Date.now() || (Number.isFinite(priorEnd) && end <= priorEnd)) return false;
    return !target.minimumMode || (run.mode !== undefined && rank[run.mode] >= rank[target.minimumMode]);
  });
}
