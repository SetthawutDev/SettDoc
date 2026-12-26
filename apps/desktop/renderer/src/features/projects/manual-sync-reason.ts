/*
 * Purpose: Presents projects behavior and translates user interaction through the renderer's typed service boundary.
 * Used by:
 *   - apps/desktop/renderer/src/features/dashboard/Dashboard.tsx
 *   - apps/desktop/renderer/src/features/dashboard/ProjectCard.tsx
 *   - apps/desktop/renderer/src/features/project-details/ProjectDetails.tsx
 */
import type { ProjectActivity, ProjectCondition } from "./project-sync.types";

export const projectPausedSyncReason = "Project paused — Resume to sync. Resuming restores manual sync eligibility when no other restriction applies.";

export function manualSyncUnavailableReason(project: { activity: ProjectActivity; condition: ProjectCondition; projectPaused?: boolean }, pending: boolean): string | undefined {
  if (project.projectPaused || project.condition === "pausedProject") return projectPausedSyncReason;
  if (project.activity !== "idle") return "Wait for the active sync to finish before syncing again.";
  if (project.condition === "offline") return "Reconnect Notion in Settings to sync.";
  if (project.condition === "storageUnavailable") return "Sync unavailable because storage is unavailable. Restore access to the storage location to sync.";
  if (pending) return "Wait for the pending request to finish before syncing.";
  return undefined;
}
