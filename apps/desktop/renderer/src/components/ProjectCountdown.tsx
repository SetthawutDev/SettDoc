/*
 * Purpose: Presents Project Countdown behavior and translates user interaction through the renderer's typed service boundary.
 * Used by:
 *   - apps/desktop/renderer/src/components/ProjectCountdown.test.tsx
 *   - apps/desktop/renderer/src/features/dashboard/ProjectCard.tsx
 */
import { useEffect, useState } from "react";
import type { ProjectSchedule, ScheduleMode } from "../services/sync-schedule.types";
import { formatScheduleCountdown } from "./SyncScheduleCountdown";

const labels: Record<ScheduleMode, string> = { incremental: "Incremental", refresh_hierarchy: "Refresh Hierarchy", full: "Full Sync" };

// Service subscriptions and asynchronous updates belong to this component lifecycle, including
// navigation away from the current surface.
export function ProjectCountdown({ schedule, paused = false, unavailable = false, activity, activeMode }: { schedule?: ProjectSchedule; paused?: boolean; unavailable?: boolean; activity?: string; activeMode?: ScheduleMode | null }) {
  const [now, setNow] = useState(Date.now);
  const executing = activity === "syncing" || activity === "canceling";
  const ticking = !executing && !paused && !unavailable && schedule?.status === "scheduled";
  useEffect(() => {
    setNow(Date.now());
    if (!ticking) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [ticking, schedule?.eligibleAt]);
  const running = schedule?.status === "running";
  let text = "Unavailable";
  if (executing && !running) text = `${activeMode ? labels[activeMode] : "Sync"} · Running`;
  else if (activity === "queued" && !running) text = "Waiting";
  else if (running) {
    const mode = schedule.activeMode;
    text = `${schedule.activeSource === "manual" ? "Manual" : "Automatic"} ${mode ? labels[mode] : "Sync"}${mode && mode !== "full" ? " Sync" : ""}`;
  } else if (paused || schedule?.status === "paused") text = "Paused";
  else if (!unavailable && schedule) {
    if (schedule.status === "waiting") text = "Waiting";
    else if (schedule.nextMode && schedule.eligibleAt !== null) text = `${labels[schedule.nextMode]} · ${formatScheduleCountdown(schedule.eligibleAt, now)}`;
  }
  return <span className="dn-dashboard-card__auto" aria-label="Automatic synchronization">{text}</span>;
}
