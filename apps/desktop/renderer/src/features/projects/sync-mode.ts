/*
 * Purpose: Presents projects behavior and translates user interaction through the renderer's typed service boundary.
 * Used by:
 *   - apps/desktop/renderer/src/components/SyncAction.tsx
 *   - apps/desktop/renderer/src/features/dashboard/ProjectCard.tsx
 *   - apps/desktop/renderer/src/features/dashboard/dashboard.types.ts
 *   - apps/desktop/renderer/src/features/detailed-progress/DetailedProgress.tsx
 *   - apps/desktop/renderer/src/features/detailed-progress/detailed-progress.types.ts
 *   - apps/desktop/renderer/src/features/project-details/ProjectDetails.tsx
 *   - apps/desktop/renderer/src/features/project-details/project-details.types.ts
 *   - apps/desktop/renderer/src/features/projects/ProjectSyncStatus.tsx
 *   - apps/desktop/renderer/src/features/projects/project-sync.types.ts
 *   - apps/desktop/renderer/src/features/projects/sync-mode.test.tsx
 *   - apps/desktop/renderer/src/services/sync-feedback.ts
 */
export type SyncMode = NonNullable<DocNestDesktopSyncSnapshot["activeMode"]>;

export function syncModeLabel(mode: SyncMode | null | undefined): string | undefined {
  switch (mode) {
    case "incremental": return "Incremental";
    case "refresh_hierarchy": return "Refresh Hierarchy";
    case "full": return "Full Sync";
    default: return undefined;
  }
}

export function activeSyncLabel(mode: SyncMode | null | undefined): string {
  const label = syncModeLabel(mode);
  return label ? `Syncing · ${label}` : "Determining mode…";
}
