/*
 * Purpose: Checks DocNestApp.progress behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { renderWithFoundation } from "../test/render";
import { DocNestApp } from "./DocNestApp";

afterEach(() => { delete window.docnest; vi.restoreAllMocks(); });

it.each([["dashboard", "button"], ["project", "button"], ["dashboard", "escape"], ["project", "escape"]] as const)("View Progress opens live UI-05 from %s and %s returns without canceling", async (origin, closeMethod) => {
  const project: DocNestDesktopProjectDetailsSnapshot = {
    projectKey: "root", title: "Real Project", notionRootUrl: "https://www.notion.so/root",
    tree: [], localPath: "/fake/root", paused: false, connection: "connected", background: "running", storage: "available",
  };
  const sync: DocNestDesktopSyncSnapshot = {
    projectKey: "root", activity: "syncing", activeMode: "full", startedAt: new Date().toISOString(),
    progress: { completed: 17, total: 42, stage: "Synchronizing pages…" }, latestRun: null,
  };
  const perform = vi.fn(async () => sync);
  window.docnest = {
    dashboard: { getSnapshot: vi.fn(async () => ({
      connection: "connected", background: "running", storage: "available",
      projects: [{ projectKey: "root", title: "Real Project", localPath: "/fake/root", paused: false }],
    })), perform: vi.fn() },
    projectDetails: { getSnapshot: vi.fn(async () => project), perform: vi.fn() },
    sync: { getSnapshot: vi.fn(async () => sync), perform },
  } as unknown as NonNullable<Window["docnest"]>;
  const timers = vi.spyOn(globalThis, "setInterval");
  const clear = vi.spyOn(globalThis, "clearInterval");
  const user = userEvent.setup();
  const { unmount } = renderWithFoundation(<DocNestApp />);
  await screen.findByRole("button", { name: "View Progress" });
  if (origin === "project") await user.click(screen.getByRole("button", { name: "View Details" }));
  await user.click(await screen.findByRole("button", { name: "View Progress" }));
  expect(await screen.findByText("Detailed progress")).toBeVisible();
  expect(screen.queryByText("Full")).not.toBeInTheDocument();
  expect(within(screen.getByRole("dialog", { name: "Detailed Progress" })).getByText("17 / 42")).toBeVisible();
  expect(document.querySelector("[inert]")).toHaveAttribute("aria-hidden", "true");
  const progressTimer = timers.mock.results.at(-1)!.value;
  if (closeMethod === "escape") await user.keyboard("{Escape}");
  else await user.click(screen.getByRole("button", { name: "Close" }));
  expect(await screen.findByRole("button", { name: origin === "project" ? /Back/ : "View Details" })).toBeVisible();
  expect(screen.queryByText("Detailed progress")).not.toBeInTheDocument();
  expect(clear).toHaveBeenCalledWith(progressTimer);
  expect(perform).not.toHaveBeenCalled();
  unmount();
});
