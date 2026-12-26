/*
 * Purpose: Presents projects behavior and translates user interaction through the renderer's typed service boundary.
 * Used by:
 *   - apps/desktop/renderer/src/features/projects/index.ts
 */
import { activeSyncLabel, type SyncMode } from "./sync-mode";
import { StatusBadge, type StatusTone } from "../../components/StatusBadge";
import type { LatestRun, ProjectActivity, ProjectCondition, RunOutcome } from "./project-sync.types";

type StatusPresentation = { label: string; tone: StatusTone };
const outcomes: Record<RunOutcome, StatusPresentation> = {
  success: { label: "Synced", tone: "success" },
  partialSuccess: { label: "Attention", tone: "attention" },
  failed: { label: "Failed", tone: "error" },
  canceled: { label: "Canceled", tone: "neutral" },
};

export function presentRunOutcome(run: LatestRun): StatusPresentation {
  // Partial cleanup and inconsistent summaries must never look fully synced.
  if (run.outcome === "success" && (run.counts.failed > 0 || (run.issueCount ?? 0) > 0 || (run.issues?.length ?? 0) > 0)) {
    return outcomes.partialSuccess;
  }
  return outcomes[run.outcome];
}

interface ProjectSyncState {
  maintenance?: DocNestSyncMaintenance;
  activity: ProjectActivity;
  activeMode?: SyncMode | null;
  condition: ProjectCondition;
  latestRun?: LatestRun;
  projectPaused?: boolean;
}

function currentStatus(snapshot: ProjectSyncState): StatusPresentation {
  if (snapshot.activity === "syncing") return { label: activeSyncLabel(snapshot.activeMode), tone: "active" };
  if (snapshot.activity === "queued") return { label: "Queued", tone: "active" };
  if (snapshot.activity === "canceling") return { label: "Canceling…", tone: "active" };
  if (snapshot.condition === "storageUnavailable") return { label: "Storage Unavailable", tone: "attention" };
  if (snapshot.condition === "offline") return { label: "Disconnected", tone: "attention" };
  if (snapshot.maintenance && snapshot.latestRun?.outcome !== "failed") return { label: "Attention", tone: "attention" };
  // Scheduling pauses describe future automatic work, not a run's outcome.
  return snapshot.latestRun ? presentRunOutcome(snapshot.latestRun) : { label: "Not Synced", tone: "neutral" };
}

export function ProjectSyncStatus({ snapshot }: { snapshot: ProjectSyncState }) {
  const status = currentStatus(snapshot);
  return <>
    <StatusBadge aria-label={`Synchronization status: ${status.label}`} tone={status.tone}>{status.label}</StatusBadge>
    {snapshot.projectPaused || snapshot.condition === "pausedProject" ? (
      <StatusBadge aria-label="Project scheduling: Project paused" tone="neutral">Project paused</StatusBadge>
    ) : null}
  </>;
}
