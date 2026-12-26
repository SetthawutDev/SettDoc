/*
 * Purpose: Checks automatic sync countdown qa behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { act, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import observationsJson from "../../../../../tests/fixtures/automatic-sync-qa-observations.json";
import { Dashboard } from "../features/dashboard/Dashboard";
import type { DashboardSnapshot } from "../features/dashboard/dashboard.types";
import type { SyncScheduleSnapshot } from "../services/sync-schedule.types";

type Event = { event: string; project?: string; mode?: "incremental" | "refresh_hierarchy" | "full"; at: number; outcome?: "success" | "partial_success" | "failed" | "canceled"; summary?: { committed?: number; unchanged?: number; failed?: number } };
type Sample = { at: number; snapshot: SyncScheduleSnapshot };
type Case = { samples: Record<string, Sample>; events: Event[] };
const observations = observationsJson as unknown as Record<string, Case>;
const labels = { incremental: "Incremental", refresh_hierarchy: "Refresh Hierarchy", full: "Full Sync" };
const modes = Object.keys(labels) as Array<keyof typeof labels>;
afterEach(() => { vi.useRealTimers(); delete window.docnest; });
function dashboard(sample: Sample, events: Event[]): DashboardSnapshot {
  return { connection: "connected", storage: "available", background: sample.snapshot.status === "paused" ? "paused" : "running",
    projects: (sample.snapshot.projects ?? []).map((row, i) => {
      const completed = events.filter(event => event.event === "complete" && event.project === row.projectKey && event.at <= sample.at).at(-1);
      return { key: row.projectKey, title: `Project ${String.fromCharCode(65 + i)}`, localPath: `/synthetic/${row.projectKey}`,
        activity: row.status === "running" ? "syncing" : row.status === "waiting" ? "queued" : "idle",
        activeMode: row.activeMode, condition: row.status === "paused" ? "pausedProject" : "normal", cancelable: row.status === "running",
        latestRun: completed?.outcome ? { outcome: completed.outcome === "partial_success" ? "partialSuccess" : completed.outcome, mode: completed.mode, when: new Date(completed.at).toISOString(),
          counts: { successful: completed.summary?.committed ?? 0, skipped: completed.summary?.unchanged ?? 0, failed: completed.summary?.failed ?? 0 } } : undefined };
    }) };
}
function card(index = 0) { return screen.getByRole("button", { name: `Project ${String.fromCharCode(65 + index)}` }).closest(".dn-dashboard-card") as HTMLElement; }
async function mount(name: string, label: string) {
  const data = observations[name], sample = data.samples[label];
  vi.useFakeTimers(); vi.setSystemTime(sample.at);
  const getSnapshot = vi.fn().mockResolvedValue(sample.snapshot);
  window.docnest = { syncSchedule: { getSnapshot } } as unknown as Window["docnest"];
  const view = render(<Dashboard snapshot={dashboard(sample, data.events)} onIntent={vi.fn()} />);
  await act(async () => {});
  return { ...view, getSnapshot, data, sample };
}

it.each(modes)("%s real-backend deadline decreases on its project card and becomes Due without claiming it starts", async mode => {
  const { getSnapshot } = await mount(mode, "scheduled");
  expect(within(card()).getByLabelText("Automatic synchronization")).toHaveTextContent(`${labels[mode]} · 01:30`);
  expect(getSnapshot).toHaveBeenCalledTimes(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
  expect(getSnapshot).toHaveBeenCalledTimes(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(85000); });
  expect(within(card()).getByLabelText("Automatic synchronization")).toHaveTextContent(`${labels[mode]} · 00:01`);
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(within(card()).getByLabelText("Automatic synchronization")).toHaveTextContent(`${labels[mode]} · Due`);
  expect(card()).not.toHaveTextContent("Automatic Incremental Sync");
  // One poll shared by every card and navbar, no reads for individual ticks.
  expect(getSnapshot).toHaveBeenCalledTimes(19);
  const header = document.querySelector("header")!;
  expect(header).toHaveTextContent("Auto-Sync Enabled");
  expect(header).not.toHaveTextContent(/Incremental|Hierarchy|Full Sync|\d\d:\d\d/);
});
it.each(modes)("%s actual runtime start is rendered as automatic running", async mode => {
  await mount(mode, "running");
  expect(within(card()).getByLabelText("Automatic synchronization")).toHaveTextContent(`Automatic ${labels[mode]}${mode === "full" ? "" : " Sync"}`);
  expect(card()).not.toHaveTextContent("01:30");
});
it.each(modes)("%s actual completion displays the committed next deadline and completed outcome", async mode => {
  await mount(mode, "completed");
  expect(within(card()).getByLabelText("Automatic synchronization")).toHaveTextContent(mode === "refresh_hierarchy" ? "Incremental · 02:58" : "Incremental · 05:00");
  expect(card()).toHaveTextContent("Latest completed synchronization:");
  expect(card()).toHaveTextContent("Synced");
});
it("three real isolated projects retain different countdowns and one common polling cadence", async () => {
  const { getSnapshot } = await mount("three_projects", "scheduled");
  const expected = ["Incremental · 02:00", "Refresh Hierarchy · 04:00", "Full Sync · 01:00"];
  expected.forEach((text, i) => expect(within(card(i)).getByLabelText("Automatic synchronization")).toHaveTextContent(text));
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(within(card(0)).getByLabelText("Automatic synchronization")).toHaveTextContent("Incremental · 01:59");
  expect(within(card(1)).getByLabelText("Automatic synchronization")).toHaveTextContent("Refresh Hierarchy · 03:59");
  expect(within(card(2)).getByLabelText("Automatic synchronization")).toHaveTextContent("Full Sync · 00:59");
  expect(getSnapshot).toHaveBeenCalledTimes(1);
});
it("waiting and running project states agree with the shared queue snapshot", async () => {
  await mount("three_projects", "waiting");
  expect(within(card(0)).getByLabelText("Automatic synchronization")).toHaveTextContent("Waiting");
  expect(within(card(2)).getByLabelText("Automatic synchronization")).toHaveTextContent("Automatic Full Sync");
});
it.each(modes)("manual %s hides only its own countdown and restarts from actual coverage", async mode => {
  const { rerender, data } = await mount(`manual_${mode}`, "running");
  expect(within(card(0)).getByLabelText("Automatic synchronization")).toHaveTextContent(`Manual ${labels[mode]}${mode === "full" ? "" : " Sync"}`);
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(within(card(1)).getByLabelText("Automatic synchronization")).toHaveTextContent("Incremental · 04:59");
  const next = data.samples.completed;
  vi.setSystemTime(next.at);
  window.docnest = { syncSchedule: { getSnapshot: vi.fn().mockResolvedValue(next.snapshot) } } as unknown as Window["docnest"];
  rerender(<Dashboard snapshot={dashboard(next, data.events)} onIntent={vi.fn()} />); await act(async () => {});
  expect(within(card(0)).getByLabelText("Automatic synchronization")).toHaveTextContent(mode === "refresh_hierarchy" ? "Incremental · 03:58" : "Incremental · 05:00");
  expect(within(card(1)).getByLabelText("Automatic synchronization")).toHaveTextContent("Incremental · 03:58");
});
it("paused and invalid metadata states do not invent a deadline", async () => {
  const { rerender, data } = await mount("performance_safety", "paused");
  for (let i = 0; i < 3; i++) expect(within(card(i)).getByLabelText("Automatic synchronization")).toHaveTextContent("Paused");
  const invalid = data.samples.invalid;
  window.docnest = { syncSchedule: { getSnapshot: vi.fn().mockResolvedValue(invalid.snapshot) } } as unknown as Window["docnest"];
  rerender(<Dashboard snapshot={dashboard(invalid, data.events)} onIntent={vi.fn()} />); await act(async () => {});
  expect(within(card(2)).getByLabelText("Automatic synchronization")).toHaveTextContent("Unavailable");
});

it("shows the actual next dispatched mode when smaller modes are overdue", async () => {
  const { data } = await mount("overdue_display_order", "beforeEvaluation");
  expect(within(card()).getByLabelText("Automatic synchronization")).toHaveTextContent("Incremental · Due");
  expect(data.events.find(event => event.event === "start")?.mode).toBe("incremental");
});
