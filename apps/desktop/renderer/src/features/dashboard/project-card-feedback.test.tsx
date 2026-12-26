/*
 * Purpose: Checks project card feedback behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderWithFoundation } from "../../test/render";
import { DashboardController } from "./DashboardController";
import type { DashboardService, DashboardSnapshot } from "./dashboard.types";

function deferred() {
  let resolve!: () => void, reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
async function setup() {
  const gate = deferred();
  const snapshot: DashboardSnapshot = { connection: "connected", storage: "available", background: "running", projects: ["A", "B"].map(key => ({
    key, title: key, localPath: `/synthetic/${key}`, activity: "idle", condition: "normal",
    latestRun: { outcome: "success", mode: "full", when: "Earlier", counts: { successful: 3, skipped: 0, failed: 0 } },
  })) };
  const service: DashboardService = { getSnapshot: async () => snapshot, subscribe: () => () => {}, perform: vi.fn(() => gate.promise) };
  const view = renderWithFoundation(<DashboardController service={service} />);
  await act(async () => vi.advanceTimersByTime(450));
  const card = screen.getByRole("region", { name: "A" });
  return { ...view, card, gate, service, timers: vi.getTimerCount() };
}
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("confirms only the acknowledged copy on its own card for 1500 ms, without a routine banner", async () => {
  const h = await setup();
  const copy = within(h.card).getByRole("button", { name: "Copy Path" });
  fireEvent.click(copy); fireEvent.click(copy);
  expect(h.service.perform).toHaveBeenCalledTimes(1);
  expect(copy).toBeDisabled();
  expect(copy).toHaveAttribute("aria-busy", "true");
  expect(h.card.querySelector('[data-copied="true"]')).toBeNull();
  expect(screen.getByRole("status")).toHaveAttribute("data-announcement-only", "true");
  await act(async () => h.gate.resolve());
  expect(copy).toHaveAttribute("title", "Path copied for A");
  expect(h.card.querySelector('[data-copied="true"]')).not.toBeNull();
  expect(screen.getByRole("region", { name: "B" }).querySelector('[data-copied="true"]')).toBeNull();
  expect(screen.getByRole("status")).toBeEmptyDOMElement();
  await act(async () => vi.advanceTimersByTime(1499));
  expect(copy).toHaveAttribute("title", "Path copied for A");
  await act(async () => vi.advanceTimersByTime(1));
  expect(copy).toHaveAttribute("title", "Copy Path");
});

it("keeps failed copy actionable and sanitized, with no false confirmation", async () => {
  const h = await setup();
  fireEvent.click(within(h.card).getByRole("button", { name: "Copy Path" }));
  await act(async () => h.gate.reject(new Error("PRIVATE clipboard detail")));
  expect(h.card.querySelector('[data-copied="true"]')).toBeNull();
  expect(screen.getByRole("alert")).toHaveTextContent("Copy path could not be completed");
  expect(screen.getByRole("alert")).not.toHaveTextContent("PRIVATE");
  expect(within(h.card).getByRole("button", { name: "Copy Path" })).toBeEnabled();
});

it.each([true, false])("keeps Open Folder guarded and silent on success; failure=%s", async fail => {
  const h = await setup();
  const open = within(h.card).getByRole("button", { name: "Open Folder" });
  fireEvent.click(open); fireEvent.click(open);
  expect(open).toBeDisabled();
  expect(open).toHaveAttribute("aria-busy", "true");
  expect(h.service.perform).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("status")).toHaveAttribute("data-announcement-only", "true");
  await act(async () => fail ? h.gate.reject(new Error("PRIVATE folder")) : h.gate.resolve());
  if (fail) expect(screen.getByRole("alert")).toHaveTextContent("Open folder could not be completed");
  else expect(screen.getByRole("status")).toBeEmptyDOMElement();
  expect(open).toBeEnabled();
});

it("removes the copy timer on unmount", async () => {
  const h = await setup();
  fireEvent.click(within(h.card).getByRole("button", { name: "Copy Path" }));
  await act(async () => h.gate.resolve());
  expect(vi.getTimerCount()).toBe(h.timers + 1);
  h.unmount();
  expect(vi.getTimerCount()).toBe(0);
});
