import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { renderWithFoundation } from "../test/render";
import { DocNestApp } from "./DocNestApp";

afterEach(() => { delete window.docnest; });

it.each([
  ["dashboard", "keep_local"], ["project", "keep_local"],
  ["dashboard", "replace_latest"], ["project", "replace_latest"],
  ["dashboard", "later"], ["project", "later"],
] as const)("Review Conflict from %s with %s opens real UI-06 and resolution refreshes the origin while keeping history", async (origin, action) => {
  let unresolved = true;
  const historical = { outcome: "partialSuccess", completedAt: "2026-10-01", counts: { successful: 17, skipped: 2, failed: 1 }, hasConflict: true, retryAvailable: true } as const;
  const sync: DocNestDesktopSyncSnapshot = { projectKey: "root", activity: "idle", activeMode: null, latestRun: historical };
  const details = vi.fn(async () => ({
    projectKey: "root", title: "Real Project", notionRootUrl: "https://www.notion.so/root", tree: [], localPath: "/mirror/root", paused: false,
    connection: "connected", background: "running", storage: "available", hasUnresolvedConflict: unresolved,
  }));
  const dashboard = vi.fn(async () => ({
    connection: "connected", background: "running", storage: "available",
    projects: [{ projectKey: "root", title: "Real Project", localPath: "/mirror/root", paused: false, hasUnresolvedConflict: unresolved }],
  }));
  const perform = vi.fn(async () => { if (action !== "later") unresolved = false; return { status: "completed" }; });
  window.docnest = {
    dashboard: { getSnapshot: dashboard, perform: vi.fn() },
    projectDetails: { getSnapshot: details, perform: vi.fn() },
    sync: { getSnapshot: vi.fn(async () => sync), perform: vi.fn() },
    conflicts: {
      getSnapshot: vi.fn(async () => ({ status: "ready", conflict: { descriptor: "opaque", projectName: "Real Project", fileName: "Affected.md", localPath: "/mirror/root/Affected.md" } })),
      perform,
    },
  } as unknown as NonNullable<Window["docnest"]>;
  const user = userEvent.setup();
  renderWithFoundation(<DocNestApp />);
  if (origin === "project") await user.click(await screen.findByRole("button", { name: "View Details" }));
  await user.click(await screen.findByRole("button", { name: "Review Conflict" }));
  expect(await screen.findByRole("dialog", { name: "Resolve Local Edit" })).toBeVisible();
  expect(screen.getByText("/mirror/root/Affected.md")).toBeVisible();
  if (action === "replace_latest") await user.click(screen.getByRole("radio", { name: "Replace with Latest Notion" }));
  await user.click(screen.getByRole("button", { name: action === "keep_local" ? "Keep Local" : action === "later" ? "Later" : "Replace with Latest Notion" }));
  expect(await screen.findByRole("button", { name: origin === "project" ? /Back/ : "View Details" })).toBeVisible();
  if (action !== "later") await waitFor(() => expect(screen.queryByRole("button", { name: "Review Conflict" })).not.toBeInTheDocument());
  else expect(await screen.findByRole("button", { name: "Review Conflict" })).toBeVisible();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(perform).toHaveBeenCalledExactlyOnceWith({ projectKey: "root", descriptor: "opaque", action });
  if (origin === "dashboard") expect(screen.getByText(/17 successful, 2 skipped/)).toBeVisible();
  else expect(screen.getByText("17")).toBeVisible();
  expect(sync.latestRun).toBe(historical);
  expect(sync.latestRun?.counts.failed).toBe(1);
  expect(origin === "project" ? details.mock.calls.length : dashboard.mock.calls.length).toBeGreaterThanOrEqual(2);
});
