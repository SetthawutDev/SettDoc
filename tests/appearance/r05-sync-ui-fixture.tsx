/*
 * Purpose: Supports r05 sync ui fixture verification using synthetic inputs and explicit test boundaries.
 * Used by:
 *   - tests/appearance/r05-sync-ui.cjs
 */
// Synthetic renderer-only fixture. No DocNest services or credentials are loaded.
import { createRoot } from "react-dom/client";
import { useState } from "react";
import "../../apps/desktop/renderer/src/styles/theme.css";
import { Dashboard } from "../../apps/desktop/renderer/src/features/dashboard/Dashboard";
import { dashboardMockSnapshot } from "../../apps/desktop/renderer/src/features/dashboard/dashboard.mock";
import type { SyncScheduleSnapshot } from "../../apps/desktop/renderer/src/services/sync-schedule.types";
let schedule: SyncScheduleSnapshot = { status: "running", activeMode: null, nextMode: "incremental", schedules: [
  { mode: "incremental", eligibleAt: Date.now() + 222000, intervalMs: 300000, status: "scheduled" },
  { mode: "refresh_hierarchy", eligibleAt: Date.now() + 900000, intervalMs: 900000, status: "scheduled" },
  { mode: "full", eligibleAt: Date.now() + 86400000, intervalMs: 86400000, status: "scheduled" },
] };
const initial = schedule;
window.docnest = {
  syncSchedule: { async getSnapshot() { return schedule; } },
  settings: { async perform(command: { paused: boolean }) {
    schedule = command.paused ? { ...initial, status: "paused", nextMode: null, schedules: initial.schedules.map(row => ({ ...row, status: "paused", eligibleAt: null })) } : initial;
    return { globallyPaused: command.paused };
  } },
} as unknown as Window["docnest"];
function Fixture() {
  const [revision, setRevision] = useState(0);
  (globalThis as any).syncUiQa = {
    setVariant(status: "running" | "paused" | "unavailable") {
      schedule = status === "running" ? initial : { ...initial, status, nextMode: null, schedules: initial.schedules.map(row => ({ ...row, status: status === "paused" ? "paused" : "unavailable", eligibleAt: null })) };
      setRevision(value => value + 1);
    },
    setActive() { schedule = { ...schedule, activeMode: "full" }; setRevision(value => value + 1); } };
  return <Dashboard snapshot={{ ...dashboardMockSnapshot, projects: [{ ...dashboardMockSnapshot.projects[1], key: `qa-${revision}` }] }} onIntent={() => {}} />;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
