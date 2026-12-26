/*
 * Purpose: Defines compile-time sync schedule.types shapes so adapters and presentation share an explicit contract.
 * Used by:
 *   - apps/desktop/renderer/src/components/ProjectCountdown.test.tsx
 *   - apps/desktop/renderer/src/components/ProjectCountdown.tsx
 *   - apps/desktop/renderer/src/components/SyncScheduleCountdown.test.tsx
 *   - apps/desktop/renderer/src/components/SyncScheduleCountdown.tsx
 *   - apps/desktop/renderer/src/components/automatic-sync-countdown-qa.test.tsx
 *   - apps/desktop/renderer/src/components/sync-ui-integration.test.tsx
 *   - apps/desktop/renderer/src/desktop.d.ts
 *   - apps/desktop/renderer/src/features/dashboard/ProjectCard.tsx
 *   - apps/desktop/renderer/src/services/useSyncSchedule.ts
 *   - tests/appearance/r05-sync-ui-fixture.tsx
 */
export type ScheduleMode = "incremental" | "refresh_hierarchy" | "full";
export interface ProjectSchedule {
  projectKey: string;
  status: "scheduled" | "due" | "waiting" | "running" | "paused" | "unavailable";
  activeMode: ScheduleMode | null;
  activeSource: "manual" | "automatic" | null;
  nextMode: ScheduleMode | null;
  eligibleAt: number | null;
}
export interface SyncScheduleSnapshot {
  projects?: ProjectSchedule[];
  status: "running" | "paused" | "unavailable";
  activeMode: ScheduleMode | null;
  nextMode: ScheduleMode | null;
  schedules: Array<{
    mode: ScheduleMode;
    intervalMs: number;
    eligibleAt: number | null;
    status: "scheduled" | "due" | "queued" | "syncing" | "paused" | "blocked" | "unavailable";
  }>;
}
export interface SyncScheduleApi {
  getSnapshot(): Promise<SyncScheduleSnapshot | null>;
}
