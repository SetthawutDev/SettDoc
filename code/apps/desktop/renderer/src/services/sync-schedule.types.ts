export type ScheduleMode = "incremental" | "refresh_hierarchy" | "full";
export interface SyncScheduleSnapshot {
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
