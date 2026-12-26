/*
 * Purpose: Checks ProjectCountdown behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { act, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ProjectCountdown } from "./ProjectCountdown";
import type { ProjectSchedule } from "../services/sync-schedule.types";
const NOW = Date.parse("2026-10-01T12:00:00Z");
const row = (values: Partial<ProjectSchedule> = {}): ProjectSchedule => ({ projectKey: "a", status: "scheduled", activeMode: null, activeSource: null, nextMode: "incremental", eligibleAt: NOW + 270000, ...values });
afterEach(() => vi.useRealTimers());
it("ticks using the system clock, becomes Due, and performs no scheduler reads", () => {
  vi.useFakeTimers(); vi.setSystemTime(NOW);
  render(<ProjectCountdown schedule={row()} />);
  expect(screen.getByLabelText("Automatic synchronization")).toHaveTextContent("Incremental · 04:30");
  vi.setSystemTime(NOW + 269000);
  act(() => { vi.advanceTimersByTime(1000); });
  expect(screen.getByLabelText("Automatic synchronization")).toHaveTextContent("Incremental · Due");
});
it.each([
  [row({ status: "waiting" }), "Waiting"],
  [row({ status: "paused" }), "Paused"],
  [row({ status: "unavailable", eligibleAt: null }), "Unavailable"],
  [row({ status: "running", activeMode: "full", activeSource: "manual" }), "Manual Full Sync"],
  [row({ status: "running", activeMode: "incremental", activeSource: "automatic" }), "Automatic Incremental Sync"],
  [row({ nextMode: "refresh_hierarchy", eligibleAt: NOW + 500000 }), "Refresh Hierarchy · 08:20"],
  [row({ nextMode: "full", eligibleAt: NOW + 44100000 }), "Full Sync · 12h 15m"],
] as const)("displays the individual state %#", (schedule, text) => {
  vi.useFakeTimers(); vi.setSystemTime(NOW);
  render(<ProjectCountdown schedule={schedule} />);
  expect(screen.getByLabelText("Automatic synchronization")).toHaveTextContent(text);
});
it("hides a running manual countdown while another project continues ticking", () => {
  vi.useFakeTimers(); vi.setSystemTime(NOW);
  const view = render(<><ProjectCountdown schedule={row()} /><ProjectCountdown schedule={row({ projectKey: "b" })} /></>);
  view.rerender(<><ProjectCountdown schedule={row({ status: "running", activeMode: "full", activeSource: "manual" })} /><ProjectCountdown schedule={row({ projectKey: "b" })} /></>);
  act(() => { vi.advanceTimersByTime(10000); });
  const values = screen.getAllByLabelText("Automatic synchronization");
  expect(values[0]).toHaveTextContent("Manual Full Sync");
  expect(values[1]).toHaveTextContent("Incremental · 04:20");
  view.unmount(); expect(vi.getTimerCount()).toBe(0);
});

it("hides stale countdown metadata as soon as the live project starts", () => {
  render(<ProjectCountdown schedule={row()} activity="syncing" activeMode="full" />);
  expect(screen.getByLabelText("Automatic synchronization")).toHaveTextContent("Full Sync · Running");
  expect(screen.queryByText(/04:30/)).toBeNull();
});
