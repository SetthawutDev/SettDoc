/*
 * Purpose: Checks DocNestApp.conflicts behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { renderWithFoundation } from "../test/render";
import { DocNestApp } from "./DocNestApp";

afterEach(() => { delete window.docnest; });

it("legacy conflict metadata stays historical and cannot open UI-06", async () => {
  const sync: DocNestDesktopSyncSnapshot = {
    projectKey: "root", activity: "idle", activeMode: null,
    latestRun: { outcome: "partialSuccess", completedAt: "2026-10-01",
      counts: { successful: 17, skipped: 2, failed: 1 }, retryAvailable: true },
  };
  const details = { projectKey: "root", title: "Real Project", notionRootUrl: "https://www.notion.so/root",
    tree: [], localPath: "/mirror/root", paused: false, connection: "connected", background: "running",
    storage: "available", hasUnresolvedConflict: true } as const;
  window.docnest = {
    dashboard: { getSnapshot: async () => ({ ...details, projects: [details] }), perform: vi.fn() },
    projectDetails: { getSnapshot: async () => details, perform: vi.fn() },
    sync: { getSnapshot: async () => sync, perform: vi.fn() },
  } as unknown as NonNullable<Window["docnest"]>;
  const user = userEvent.setup();
  renderWithFoundation(<DocNestApp />);
  expect(await screen.findByText("Attention")).toBeVisible();
  expect(screen.queryByRole("button", { name: /Review Conflict/ })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Choose sync mode" })).toBeEnabled();
  await user.click(screen.getByRole("button", { name: "View Details" }));
  expect(await screen.findByRole("heading", { name: "Real Project", level: 1 })).toBeVisible();
  expect(screen.getByRole("button", { name: "Sync" })).toBeEnabled();
  await user.click(screen.getByText("Show issue details"));
  expect(screen.getByText(/Details are unavailable/)).toBeVisible();
  expect(screen.queryByText(/Keep Local|Replace with Latest|Later/)).not.toBeInTheDocument();
});
