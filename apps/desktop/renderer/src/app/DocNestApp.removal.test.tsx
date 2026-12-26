/*
 * Purpose: Checks DocNestApp.removal behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { renderWithFoundation } from "../test/render";
import { DocNestApp } from "./DocNestApp";

afterEach(() => { delete window.docnest; });

it.each(["keep", "deleteManaged"] as const)("live removal with %s completes and Done refreshes Dashboard", async (choice) => {
  let registered = true;
  const project = { projectKey: "root", title: "Real Project", localPath: "/mirror/Project", paused: false };
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => { finish = resolve; });
  const perform = vi.fn(async () => { await gate; registered = false; return { status: "removed", localFiles: choice === "keep" ? "kept" : "deletedManaged" }; });
  const dashboard = vi.fn(async () => ({ connection: "connected", background: "running", storage: "available", projects: registered ? [project] : [] }));
  window.docnest = {
    dashboard: { getSnapshot: dashboard, perform: vi.fn() },
    projectDetails: { getSnapshot: vi.fn(async () => ({ ...project, tree: [], notionRootUrl: "https://www.notion.so/root", connection: "connected", background: "running", storage: "available" })), perform },
    sync: { getSnapshot: vi.fn(async () => ({ projectKey: "root", activity: "idle", activeMode: null, latestRun: null })), perform: vi.fn() },
  } as unknown as NonNullable<Window["docnest"]>;
  const user = userEvent.setup();
  renderWithFoundation(<DocNestApp />);
  await user.click(await screen.findByRole("button", { name: "View Details" }));
  await user.click(await screen.findByRole("button", { name: "Remove Project…" }));
  await user.click(await screen.findByRole("button", { name: "Continue" }));
  expect(screen.getByRole("radio", { name: "Keep Local Files" })).toBeChecked();
  expect(screen.getByRole("radio", { name: "Delete Local Files" })).toBeEnabled();
  if (choice === "deleteManaged") await user.click(screen.getByRole("radio", { name: "Delete Local Files" }));
  await user.click(screen.getByRole("button", { name: choice === "keep" ? "Keep Local Files" : "Delete Local Files" }));
  expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
  if (choice === "deleteManaged") expect(screen.getByRole("button", { name: "Deleting…" })).toBeDisabled();
  expect(perform).toHaveBeenCalledExactlyOnceWith("root", { type: choice === "keep" ? "removeProjectKeepLocal" : "removeProjectDeleteManaged" });
  finish();
  await user.click(await screen.findByRole("button", { name: "Done" }));
  expect(await screen.findByText("No projects yet")).toBeVisible();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.queryByText("Real Project")).not.toBeInTheDocument();
  expect(dashboard.mock.calls.length).toBeGreaterThanOrEqual(2);
});
