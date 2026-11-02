import type { DashboardProject, DashboardSnapshot } from "./dashboard.types";

export function canManuallySyncProject(project: DashboardProject): boolean {
  return project.activity === "idle" && !project.projectPaused &&
    (project.condition === "normal" || project.condition === "pausedGlobally");
}

export function canManuallySyncDashboard(snapshot: DashboardSnapshot): boolean {
  return snapshot.connection === "connected" && snapshot.storage === "available" &&
    snapshot.background !== "unableToStart";
}
