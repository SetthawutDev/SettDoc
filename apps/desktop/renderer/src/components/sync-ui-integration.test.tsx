/*
 * Purpose: Checks sync ui integration behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { Dashboard } from "../features/dashboard/Dashboard";
import { DashboardSyncSchedule } from "./SyncScheduleCountdown";
import type { SyncScheduleSnapshot } from "../services/sync-schedule.types";
import { dashboardMockSnapshot } from "../features/dashboard/dashboard.mock";
const NOW = Date.parse("2026-10-01T12:00:00Z");
const snapshot = (): SyncScheduleSnapshot => ({ status: "running", activeMode: null, nextMode: "incremental", schedules: [
  { mode: "incremental", eligibleAt: NOW + 60000, intervalMs: 300000, status: "scheduled" },
  { mode: "refresh_hierarchy", eligibleAt: NOW + 900000, intervalMs: 900000, status: "scheduled" },
  { mode: "full", eligibleAt: NOW + 86400000, intervalMs: 86400000, status: "scheduled" },
] });
afterEach(() => { vi.useRealTimers(); delete window.docnest; });
it("countdown ticks and Dashboard refreshes preserve manual menu focus and send one selected command", async () => {
  vi.useFakeTimers(); vi.setSystemTime(NOW);
  const getSnapshot = vi.fn().mockResolvedValue(snapshot());
  window.docnest = { syncSchedule: { getSnapshot } } as unknown as Window["docnest"];
  const onIntent = vi.fn(), data = { ...dashboardMockSnapshot, projects: [{ ...dashboardMockSnapshot.projects[0], activity: "idle" as const }] };
  const view = render(<Dashboard snapshot={data} onIntent={onIntent} />);
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "Choose sync mode" }));
  const menu = screen.getByRole("menu"), item = within(menu).getByRole("menuitem", { name: "Auto (Recommended)" });
  expect(item).toHaveFocus();
  await act(async () => { vi.advanceTimersByTime(5000); });
  view.rerender(<Dashboard snapshot={{ ...data }} onIntent={onIntent} />); await act(async () => {});
  expect(screen.getByRole("menu")).toBe(menu); expect(item).toHaveFocus();
  fireEvent.click(within(menu).getByRole("menuitem", { name: "Full Sync" }));
  expect(onIntent).toHaveBeenCalledExactlyOnceWith({ type: "syncProject", projectKey: data.projects[0].key, mode: "full" });
});
it("changing schedule API clears old deadlines before the new source resolves", async () => {
  const oldApi = { getSnapshot: vi.fn().mockResolvedValue(snapshot()) };
  window.docnest = { syncSchedule: oldApi } as unknown as Window["docnest"];
  const view = render(<DashboardSyncSchedule refreshKey={1} />); await act(async () => {});
  expect(screen.getByRole("button")).toHaveAccessibleName(/Auto-Sync Enabled/);
  let finish!: (value: null) => void;
  const nextApi = { getSnapshot: vi.fn(() => new Promise<null>(resolve => { finish = resolve; })) };
  window.docnest = { syncSchedule: nextApi } as unknown as Window["docnest"];
  view.rerender(<DashboardSyncSchedule refreshKey={1} />); await act(async () => {});
  expect(screen.getByRole("button")).toHaveAccessibleName("Schedule Unavailable");
  await act(async () => { finish(null); });
});
it("visibility refresh and navigation cleanup discard late reads and close both popovers", async () => {
  const user = userEvent.setup(); let finish!: (value: SyncScheduleSnapshot) => void;
  const getSnapshot = vi.fn().mockResolvedValueOnce(snapshot()).mockImplementation(() => new Promise<SyncScheduleSnapshot>(resolve => { finish = resolve; }));
  window.docnest = { syncSchedule: { getSnapshot } } as unknown as Window["docnest"];
  const data = { ...dashboardMockSnapshot, projects: [{ ...dashboardMockSnapshot.projects[0], activity: "idle" as const }] };
  const view = render(<Dashboard snapshot={data} onIntent={vi.fn()} />); await act(async () => {});
  await user.click(screen.getByRole("button", { name: /Auto-Sync Enabled/ }));
  expect(screen.getByRole("dialog", { name: "Sync Schedule" })).toHaveFocus();
  await user.click(screen.getByRole("button", { name: "Choose sync mode" }));
  expect(screen.queryByRole("dialog")).toBeNull(); expect(screen.getByRole("menu")).toBeVisible();
  fireEvent(document, new Event("visibilitychange"));
  expect(getSnapshot).toHaveBeenCalledTimes(2);
  view.unmount(); await act(async () => { finish(snapshot()); });
  fireEvent(document, new Event("visibilitychange")); fireEvent(window, new Event("focus"));
  expect(getSnapshot).toHaveBeenCalledTimes(2);
  const again = render(<Dashboard snapshot={data} onIntent={vi.fn()} />);
  expect(screen.queryByRole("menu")).toBeNull(); expect(screen.queryByRole("dialog")).toBeNull(); again.unmount();
});
