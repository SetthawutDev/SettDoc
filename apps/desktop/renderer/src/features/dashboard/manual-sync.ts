/*
 * Purpose: Presents dashboard behavior and translates user interaction through the renderer's typed service boundary.
 * Used by:
 *   - apps/desktop/renderer/src/features/dashboard/Dashboard.tsx
 *   - apps/desktop/renderer/src/features/dashboard/DashboardController.tsx
 *   - apps/desktop/renderer/src/features/dashboard/dashboard.live.ts
 */
import type { DashboardProject, DashboardSnapshot } from "./dashboard.types";

export function canManuallySyncProject(project: DashboardProject): boolean {
  return project.activity === "idle" && !project.projectPaused &&
    (project.condition === "normal" || project.condition === "pausedGlobally");
}

export function canManuallySyncDashboard(snapshot: DashboardSnapshot): boolean {
  return snapshot.connection === "connected" && snapshot.storage === "available" &&
    snapshot.background !== "unableToStart";
}
