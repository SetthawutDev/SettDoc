/*
 * Purpose: Checks DocNestApp.storage behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { renderWithFoundation } from "../test/render";
import { DocNestApp } from "./DocNestApp";
import type { ChangeStorageSnapshot } from "../features/change-storage/change-storage.types";
afterEach(() => { delete window.docnest; });
function setup() {
  let mainFolderPath = "/old";
  let pending: ChangeStorageSnapshot | null = null;
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => { finish = resolve; });
  const snapshot = () => ({ mainFolderPath, storageAvailable: true, globallyPaused: false, startAtLogin: false, appVersion: "1", connectionStatus: "connected", workspaceName: "Workspace", connectionValidation: "idle" });
  const getSettings = vi.fn(async () => snapshot());
  const perform = vi.fn(async (command: { type: string }) => {
    if (command.type === "cancel") { pending = null; return null; }
    await gate;
    mainFolderPath = "/new";
    pending = { currentPath: "/old", newPath: "/new", phase: command.type === "moveExistingMirrors" ? "moved" : "createdFresh" };
    return pending;
  });
  window.docnest = {
    dashboard: { getSnapshot: async () => ({ connection: "connected", background: "running", storage: "available", projects: [] }), perform: vi.fn() },
    sync: { getSnapshot: vi.fn(), perform: vi.fn() },
    settings: { getSnapshot: getSettings, perform: async () => { pending = { currentPath: "/old", newPath: "/new", phase: "choice" }; return snapshot(); } },
    storageChange: { getSnapshot: async () => pending, perform },
  } as unknown as NonNullable<Window["docnest"]>;
  return { perform, getSettings, finish };
}
it("selection opens live UI-08 and cancel discards candidate and refreshes Settings", async () => {
  const f = setup(); const user = userEvent.setup(); renderWithFoundation(<DocNestApp />);
  await user.click(await screen.findByRole("button", { name: "Settings" }));
  await user.click(await screen.findByRole("button", { name: "Change Storage Location" }));
  await screen.findByRole("button", { name: "Move Existing Mirrors" });
  expect(screen.getByRole("dialog")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  await screen.findByRole("button", { name: "Change Storage Location" });
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(f.perform).toHaveBeenCalledWith({ type: "cancel" });
  expect(f.getSettings.mock.calls.length).toBeGreaterThanOrEqual(2);
});
it.each(["move", "fresh"])("live %s disables duplicate submission and returns to refreshed Settings after commit", async (action) => {
  const f = setup(); const user = userEvent.setup(); renderWithFoundation(<DocNestApp />);
  await user.click(await screen.findByRole("button", { name: "Settings" }));
  await user.click(await screen.findByRole("button", { name: "Change Storage Location" }));
  await screen.findByRole("button", { name: "Move Existing Mirrors" });
  if (action === "fresh") await user.click(screen.getByRole("radio", { name: "Create Fresh Mirrors" }));
  const label = action === "move" ? "Move Existing Mirrors" : "Create Fresh Mirrors";
  await user.click(screen.getByRole("button", { name: label }));
  expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
  expect(screen.getByRole("button", { name: action === "move" ? "Moving…" : "Creating…" })).toBeDisabled();
  expect(f.perform).toHaveBeenCalledExactlyOnceWith({ type: action === "move" ? "moveExistingMirrors" : "createFreshMirrors" });
  f.finish();
  await screen.findByRole("button", { name: "Change Storage Location" });
  expect(await screen.findByText("/new")).toBeVisible();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});
