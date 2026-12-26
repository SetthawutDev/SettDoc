/*
 * Purpose: Defines the public exports of the projects module without owning a separate lifecycle.
 * Used by:
 *   - apps/desktop/renderer/src/app/ui-recovery.test.tsx
 *   - apps/desktop/renderer/src/components/SyncIssues.test.tsx
 *   - apps/desktop/renderer/src/components/SyncIssues.tsx
 *   - apps/desktop/renderer/src/components/rel02-classification.test.tsx
 *   - apps/desktop/renderer/src/components/rel03-recovery.test.tsx
 *   - apps/desktop/renderer/src/features/dashboard/ProjectCard.tsx
 *   - apps/desktop/renderer/src/features/dashboard/dashboard.live.test.ts
 *   - apps/desktop/renderer/src/features/dashboard/dashboard.live.ts
 *   - apps/desktop/renderer/src/features/dashboard/dashboard.types.ts
 *   - apps/desktop/renderer/src/features/dashboard/manual-sync.test.tsx
 *   - apps/desktop/renderer/src/features/detailed-progress/DetailedProgress.tsx
 *   - apps/desktop/renderer/src/features/detailed-progress/detailed-progress.live.ts
 *   - apps/desktop/renderer/src/features/detailed-progress/detailed-progress.types.ts
 *   - apps/desktop/renderer/src/features/project-details/ProjectDetails.tsx
 *   - apps/desktop/renderer/src/features/project-details/project-details.live.test.ts
 *   - apps/desktop/renderer/src/features/project-details/project-details.live.ts
 *   - apps/desktop/renderer/src/features/project-details/project-details.types.ts
 */
export * from "./project-sync.live";
export * from "./project-sync.types";
export * from "./ProjectSyncStatus";
