/*
 * Purpose: Checks settings updates behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderWithFoundation } from "../../test/render";
import { Settings } from "./Settings";
import { SettingsController } from "./SettingsController";
import { settingsMockSnapshot } from "./settings.mock";
import { createSettingsLiveService } from "./settings.live";
import type { SettingsUpdateStatus } from "./settings.types";

describe("Software update results", () => {
  it.each<[SettingsUpdateStatus, string]>([
    ["notChecked", "Not checked"], ["checking", "Checking"], ["upToDate", "Up to date"],
    ["available", "Update available"], ["failed", "Unable to check"],
  ])("renders %s without inventing successful checks", (status, label) => {
    renderWithFoundation(<Settings snapshot={{ ...settingsMockSnapshot, updates: {
      status, currentVersion: "1.0.1", ...(status === "available" ? { availableVersion: "1.0.2", downloadAvailable: true,
        releaseUrl: "https://github.com/SetthawutDev/SettDoc/releases/tag/v1.0.2" } : {}),
    } }} onBack={vi.fn()} onIntent={vi.fn()} />);
    expect(screen.getByText(label)).toBeVisible();
    expect(screen.getByText("1.0.1")).toBeVisible();
    expect(screen.getByRole("button", { name: "Check for Updates" })).toHaveProperty("disabled", status === "checking");
    expect(screen.queryByRole("button", { name: "Download Update" }) !== null).toBe(status === "available");
    if (status !== "upToDate") expect(screen.queryByText("Up to date")).not.toBeInTheDocument();
    expect(screen.getByText("Northstar Workspace")).toBeVisible();
  });

  it("shows a known incompatible release with notes and no download", () => {
    renderWithFoundation(<Settings snapshot={{ ...settingsMockSnapshot, updates: { ...settingsMockSnapshot.updates, downloadAvailable: false } }} onBack={vi.fn()} onIntent={vi.fn()} />);
    expect(screen.getByText("1.5.0")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Download Update" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Release Notes" })).toBeVisible();
    expect(screen.getByText(/No compatible macOS ARM64 installer/)).toBeVisible();
  });

  it("manual check, live automatic status, download and notes use the desktop service, with subscription cleanup", async () => {
    const user = userEvent.setup();
    const initial: DocNestDesktopSettingsSnapshot = { mainFolderPath: null, storageAvailable: false, globallyPaused: false,
      startAtLogin: false, appVersion: "1.0.1", connectionStatus: "disconnected", workspaceName: null, connectionValidation: "idle",
      updates: { status: "notChecked", currentVersion: "1.0.1", downloadAvailable: false } };
    let listener: ((updates: DocNestDesktopUpdates) => void) | undefined;
    let finish!: (snapshot: DocNestDesktopSettingsSnapshot) => void;
    const unsubscribe = vi.fn();
    const updated: DocNestDesktopSettingsSnapshot = { ...initial, updates: { status: "available", currentVersion: "1.0.1",
      availableVersion: "1.0.2", downloadAvailable: true, releaseUrl: "https://github.com/SetthawutDev/SettDoc/releases/tag/v1.0.2" } };
    const api = {
      getSnapshot: vi.fn(async () => initial),
      perform: vi.fn((command: DocNestDesktopSettingsCommand) => command.type === "checkForUpdates"
        ? new Promise<DocNestDesktopSettingsSnapshot>(resolve => { finish = resolve; listener?.({ ...initial.updates!, status: "checking" }); })
        : Promise.resolve(updated)),
      subscribeUpdates: vi.fn((receive: typeof listener) => { listener = receive; return unsubscribe; }),
    };
    const { unmount } = renderWithFoundation(<SettingsController service={createSettingsLiveService(api)} onBack={vi.fn()} />);
    expect(await screen.findByText("Not checked")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Check for Updates" }));
    expect(screen.getByText("Checking")).toBeVisible();
    expect(screen.getByRole("button", { name: "Check for Updates" })).toBeDisabled();
    await act(async () => { listener?.(updated.updates!); finish(updated); });
    expect(await screen.findByText("Update available")).toBeVisible();
    expect(api.perform).toHaveBeenCalledWith({ type: "checkForUpdates" });
    await user.click(screen.getByRole("button", { name: "Download Update" }));
    await user.click(screen.getByRole("button", { name: "Release Notes" }));
    expect(api.perform).toHaveBeenCalledWith({ type: "downloadUpdate" });
    expect(api.perform).toHaveBeenCalledWith({ type: "openReleaseNotes" });
    // An automatic failure changes only the update section while Settings is open.
    act(() => listener?.({ ...updated.updates!, status: "failed", downloadAvailable: false }));
    await waitFor(() => expect(screen.getByText("Unable to check")).toBeVisible());
    expect(screen.queryByText("Up to date")).not.toBeInTheDocument();
    unmount(); expect(unsubscribe).toHaveBeenCalledOnce();
  });
});
