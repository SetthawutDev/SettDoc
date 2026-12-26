/*
 * Purpose: Checks SyncScheduleCountdown behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SyncScheduleCountdown, DashboardSyncSchedule, formatScheduleCountdown } from "./SyncScheduleCountdown";
import type { SyncScheduleSnapshot } from "../services/sync-schedule.types";
import { Dashboard } from "../features/dashboard/Dashboard";
import { dashboardMockSnapshot } from "../features/dashboard/dashboard.mock";

const NOW = Date.parse("2026-10-01T12:00:00Z");
function schedule(): SyncScheduleSnapshot {
  return {
    status: "running", activeMode: null, nextMode: "incremental",
    schedules: [
      { mode: "incremental", status: "scheduled", eligibleAt: NOW + 222000, intervalMs: 300000 },
      { mode: "refresh_hierarchy", status: "scheduled", eligibleAt: NOW + 900000, intervalMs: 900000 },
      { mode: "full", status: "scheduled", eligibleAt: NOW + 86400000, intervalMs: 86400000 },
    ],
  };
}
afterEach(() => { vi.useRealTimers(); delete window.docnest; });

describe("Automatic Sync Countdown", () => {
  it("formats absolute deadlines accurately and stays Due after zero", () => {
    expect(formatScheduleCountdown(NOW + 222000, NOW)).toBe("03:42");
    expect(formatScheduleCountdown(NOW + 1, NOW)).toBe("00:01");
    expect(formatScheduleCountdown(NOW + 86400000, NOW)).toBe("24h 0m");
    expect(formatScheduleCountdown(NOW - 1, NOW)).toBe("Due");
    expect(formatScheduleCountdown(NOW - 300000, NOW)).toBe("Due");
  });

  it("keeps all project deadlines out of the navbar and global controls", () => {
    render(<SyncScheduleCountdown snapshot={schedule()} onSetPaused={vi.fn()} />);
    expect(screen.getByRole("button")).toHaveAccessibleName("Auto-Sync Enabled");
    fireEvent.click(screen.getByRole("button"));
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.queryByText(/03:42|15:00|24h/)).toBeNull();
    expect(screen.getByRole("switch")).toBeEnabled();
  });

  it("supports Enter, Space, ArrowDown, Escape, outside clicks and tab dismissal", async () => {
    const user = userEvent.setup();
    render(<><SyncScheduleCountdown snapshot={schedule()} /><button>Outside</button></>);
    const trigger = screen.getByRole("button", { name: /Auto-Sync Enabled/ });
    await user.tab(); expect(trigger).toHaveFocus();
    await user.keyboard("{Enter}");
    let dialog = screen.getByRole("dialog", { name: "Sync Schedule" });
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(trigger).toHaveAttribute("aria-controls", dialog.id);
    expect(dialog).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(trigger).toHaveFocus(); expect(screen.queryByRole("dialog")).toBeNull();
    await user.keyboard(" "); expect(screen.getByRole("dialog")).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Outside" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    trigger.focus(); await user.keyboard("{ArrowDown}");
    dialog = screen.getByRole("dialog"); expect(dialog).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Outside" })).toHaveFocus();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  it("keeps global automatic controls before Add Project and preserves Dashboard navbar actions", () => {
    render(<Dashboard snapshot={dashboardMockSnapshot} onIntent={vi.fn()} />);
    const toolbar = screen.getByRole("button", { name: "Schedule Unavailable" }).closest("header")!;
    expect(within(toolbar).getAllByRole("button").map((button) => button.getAttribute("aria-label") ?? button.textContent)).toEqual([
      "Schedule Unavailable", "Add Project", "Sync All", "Settings",
    ]);
    expect(toolbar).toHaveTextContent("SettDoc/Dashboard");
  });

  it("refreshes on Dashboard changes, focus and polling; failed reads clear stale schedules", async () => {
    vi.useFakeTimers(); vi.setSystemTime(NOW);
    const getSnapshot = vi.fn().mockResolvedValue(schedule());
    window.docnest = { syncSchedule: { getSnapshot } } as unknown as Window["docnest"];
    const { rerender, unmount } = render(<DashboardSyncSchedule refreshKey={1} />);
    await act(async () => {});
    expect(screen.getByRole("button")).toHaveAccessibleName("Auto-Sync Enabled");
    expect(getSnapshot).toHaveBeenCalledTimes(1);
    await act(async () => { vi.advanceTimersByTime(4000); });
    expect(getSnapshot).toHaveBeenCalledTimes(1);
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(getSnapshot).toHaveBeenCalledTimes(2);
    rerender(<DashboardSyncSchedule refreshKey={2} />); await act(async () => {});
    expect(getSnapshot).toHaveBeenCalledTimes(3);
    getSnapshot.mockRejectedValue(new Error("unavailable"));
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(screen.getByRole("button")).toHaveAccessibleName("Schedule Unavailable");
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("serializes slow reads and refreshes after a Dashboard change during a pending read", async () => {
    let resolve!: (value: SyncScheduleSnapshot) => void;
    const getSnapshot = vi.fn().mockImplementationOnce(() => new Promise((done) => { resolve = done; })).mockResolvedValue(null);
    window.docnest = { syncSchedule: { getSnapshot } } as unknown as Window["docnest"];
    const { rerender } = render(<DashboardSyncSchedule refreshKey={1} />);
    rerender(<DashboardSyncSchedule refreshKey={2} />);
    await act(async () => {});
    expect(getSnapshot).toHaveBeenCalledTimes(1);
    await act(async () => { resolve(schedule()); });
    expect(getSnapshot).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button")).toHaveAccessibleName("Schedule Unavailable");
  });
});


describe("Global automatic sync control", () => {
  function install(paused = true) {
    let snapshot: SyncScheduleSnapshot = { ...schedule(), status: paused ? "paused" as const : "running" as const };
    const getSnapshot = vi.fn(async () => snapshot);
    const perform = vi.fn(async (command: { paused: boolean }) => {
      snapshot = { ...schedule(), status: command.paused ? "paused" : "running" };
      return { globallyPaused: command.paused };
    });
    window.docnest = { syncSchedule: { getSnapshot }, settings: { perform } } as unknown as Window["docnest"];
    return { getSnapshot, perform, setSnapshot(value: SyncScheduleSnapshot) { snapshot = value; } };
  }

  it.each([true, false])("renders and invokes the validated Settings command from paused=%s", async (paused) => {
    vi.useFakeTimers(); vi.setSystemTime(NOW);
    const api = install(paused);
    render(<DashboardSyncSchedule refreshKey={1} />);
    await act(async () => {});
    fireEvent.click(screen.getByRole("button"));
    const label = "Auto-Sync";
    expect(screen.getByRole("switch", { name: label })).toBeEnabled();
    expect(screen.getByRole("switch", { name: label })).toHaveAttribute("aria-checked", String(!paused));
    expect(screen.getByText(paused ? "Scheduled synchronization is paused." : "Pausing prevents new automatic syncs. Active work continues.")).toBeVisible();
    await act(async () => { fireEvent.click(screen.getByRole("switch", { name: label })); });
    expect(api.perform).toHaveBeenCalledExactlyOnceWith({ type: "setGlobalPause", paused: !paused });
    expect(api.getSnapshot).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("switch", { name: label })).toHaveAttribute("aria-checked", String(paused));
    expect(screen.getByRole("button", { name: paused ? "Auto-Sync Enabled" : "Auto-Sync Paused" })).toBeVisible();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("waits for backend confirmation and refreshed timestamps; blocks repeated clicks", async () => {
    vi.useFakeTimers(); vi.setSystemTime(NOW);
    const api = install();
    let confirm!: (value: { globallyPaused: boolean }) => void;
    api.perform.mockImplementationOnce(() => new Promise((resolve) => { confirm = resolve; }));
    render(<DashboardSyncSchedule refreshKey={1} />); await act(async () => {});
    fireEvent.click(screen.getByRole("button"));
    const action = screen.getByRole("switch", { name: "Auto-Sync" });
    fireEvent.click(action); fireEvent.click(action);
    expect(action).toBeDisabled(); expect(action).toHaveAttribute("aria-busy", "true");
    expect(action).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("button", { name: "Auto-Sync Paused" })).toBeVisible();
    expect(api.perform).toHaveBeenCalledTimes(1); expect(api.getSnapshot).toHaveBeenCalledTimes(1);
    const fresh = schedule(); fresh.schedules[0].eligibleAt = NOW + 42000;
    api.setSnapshot(fresh);
    await act(async () => { confirm({ globallyPaused: false }); });
    expect(screen.getByRole("button", { name: "Auto-Sync Enabled" })).toBeVisible();
    expect(screen.getByRole("switch", { name: "Auto-Sync" })).toBeEnabled();
  });

  it.each(["rejection", "unconfirmed"])("shows actionable errors after %s and permits retry", async (failure) => {
    const api = install();
    if (failure === "rejection") api.perform.mockRejectedValueOnce(new Error("IPC failed"));
    else api.perform.mockResolvedValueOnce({ globallyPaused: true });
    render(<DashboardSyncSchedule refreshKey={1} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Auto-Sync Paused" })).toBeVisible());
    fireEvent.click(screen.getByRole("button"));
    fireEvent.click(screen.getByRole("switch", { name: "Auto-Sync" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Check the current state and try again.");
    expect(screen.getByRole("switch")).not.toBeChecked();
    expect(screen.getByRole("switch", { name: "Auto-Sync" })).toBeEnabled();
    expect(api.getSnapshot).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("switch", { name: "Auto-Sync" }));
    await waitFor(() => expect(screen.getByRole("switch", { name: "Auto-Sync" })).toBeChecked());
  });

  it("supports keyboard action activation, Escape focus restoration and outside dismissal", async () => {
    const user = userEvent.setup(); install();
    render(<><DashboardSyncSchedule refreshKey={1} /><button>Outside</button></>);
    const trigger = await screen.findByRole("button", { name: "Auto-Sync Paused" });
    trigger.focus(); await user.keyboard("{ArrowDown}");
    await user.tab(); expect(screen.getByRole("switch", { name: "Auto-Sync" })).toHaveFocus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.getByRole("switch", { name: "Auto-Sync" })).toBeChecked());
    await user.keyboard(" ");
    await waitFor(() => expect(screen.getByRole("switch")).not.toBeChecked());
    await user.keyboard("{Escape}"); expect(trigger).toHaveFocus();
    await user.keyboard(" "); await user.click(screen.getByRole("button", { name: "Outside" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("uses global status during active work and remains running with no eligible projects", async () => {
    const api = install(false);
    api.setSnapshot({ ...schedule(), status: "paused", activeMode: "full" });
    const { unmount } = render(<DashboardSyncSchedule refreshKey={1} />);
    fireEvent.click(await screen.findByRole("button", { name: "Syncing · Auto-Sync Paused" }));
    expect(screen.getByRole("switch", { name: "Auto-Sync" })).toBeEnabled();
    expect(screen.getByRole("switch")).not.toBeChecked();
    expect(within(screen.getByRole("dialog")).getByText("Paused")).toBeVisible();
    unmount();
    api.setSnapshot({ ...schedule(), nextMode: null, schedules: schedule().schedules.map((row) => ({ ...row, eligibleAt: null, status: "paused" })) });
    render(<DashboardSyncSchedule refreshKey={2} />);
    fireEvent.click(await screen.findByRole("button", { name: "Auto-Sync Enabled" }));
    expect(screen.getByRole("switch")).toBeChecked();
    expect(screen.queryByText("On Hold")).toBeNull();
    expect(screen.getByRole("switch", { name: "Auto-Sync" })).toBeEnabled();
  });

  it("observes external Settings changes on polling and navigation remount", async () => {
    vi.useFakeTimers(); vi.setSystemTime(NOW);
    const api = install(false);
    const first = render(<DashboardSyncSchedule refreshKey={1} />); await act(async () => {});
    api.setSnapshot({ ...schedule(), status: "paused" });
    await act(async () => { vi.advanceTimersByTime(5000); });
    expect(screen.getByRole("button", { name: "Auto-Sync Paused" })).toBeVisible();
    first.unmount(); api.setSnapshot(schedule());
    render(<DashboardSyncSchedule refreshKey={1} />); await act(async () => {});
    expect(screen.getByRole("button", { name: /Auto-Sync Enabled/ })).toBeVisible();
  });

  it("disables control for unavailable snapshots", async () => {
    const api = install(); api.getSnapshot.mockRejectedValue(new Error("unavailable"));
    render(<DashboardSyncSchedule refreshKey={1} />); await act(async () => {});
    fireEvent.click(screen.getByRole("button"));
    expect(screen.getByRole("switch", { name: "Auto-Sync" })).toBeDisabled();
    expect(api.perform).not.toHaveBeenCalled();
  });
});


it("keeps the action pending until a fresh read following an in-flight poll completes", async () => {
  vi.useFakeTimers(); vi.setSystemTime(NOW);
  const paused = { ...schedule(), status: "paused" as const };
  let finishPoll!: (value: SyncScheduleSnapshot) => void;
  let finishRefresh!: (value: SyncScheduleSnapshot) => void;
  const getSnapshot = vi.fn().mockResolvedValueOnce(paused)
    .mockImplementationOnce(() => new Promise((resolve) => { finishPoll = resolve; }))
    .mockImplementationOnce(() => new Promise((resolve) => { finishRefresh = resolve; }));
  const perform = vi.fn(async () => ({ globallyPaused: false }));
  window.docnest = { syncSchedule: { getSnapshot }, settings: { perform } } as unknown as Window["docnest"];
  render(<DashboardSyncSchedule refreshKey={1} />); await act(async () => {});
  fireEvent.click(screen.getByRole("button"));
  await act(async () => { vi.advanceTimersByTime(5000); });
  await act(async () => { fireEvent.click(screen.getByRole("switch", { name: "Auto-Sync" })); });
  expect(getSnapshot).toHaveBeenCalledTimes(2);
  await act(async () => { finishPoll(paused); });
  expect(getSnapshot).toHaveBeenCalledTimes(3);
  expect(screen.getByRole("switch", { name: "Auto-Sync" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Auto-Sync Paused" })).toBeVisible();
  await act(async () => { finishRefresh(schedule()); });
  expect(screen.getByRole("switch", { name: "Auto-Sync" })).toBeEnabled();
});


describe("Global status presentation", () => {
  it("consolidates unavailable status with a functional existing Settings route", async () => {
    const user = userEvent.setup(), onIntent = vi.fn();
    render(<Dashboard snapshot={dashboardMockSnapshot} onIntent={onIntent} />);
    await user.click(screen.getByRole("button", { name: "Schedule Unavailable" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getAllByText("Unavailable")).toHaveLength(1);
    expect(within(dialog).queryByRole("list")).toBeNull();
    expect(within(dialog).getByRole("switch", { checked: false })).toBeDisabled();
    expect(dialog).toHaveTextContent("Check Settings to restore automatic scheduling.");
    await user.tab(); expect(within(dialog).getByRole("button", { name: "Settings" })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(onIntent).toHaveBeenCalledExactlyOnceWith({ type: "openSettings" });
  });

  it("disables a missing control API without falsely turning off enabled global scheduling", () => {
    render(<SyncScheduleCountdown snapshot={schedule()} />);
    fireEvent.click(screen.getByRole("button"));
    expect(screen.getByRole("switch", { checked: true })).toBeDisabled();
    expect(within(screen.getByRole("dialog")).getByText("Active")).toBeVisible();
  });
});
