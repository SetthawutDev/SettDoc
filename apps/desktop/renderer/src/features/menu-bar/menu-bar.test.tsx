/*
 * Purpose: Checks menu bar behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderWithFoundation } from "../../test/render";
import { MenuBarPreview } from "./MenuBarPreview";
import { getMenuBarPresentation } from "./menu-bar.presentation";
import type { MenuBarOperatingStatus } from "./menu-bar.types";

describe("UI-11 Menu Bar", () => {
  it("renders exactly the three approved actions with conventional grouping", () => {
    renderWithFoundation(<MenuBarPreview snapshot={{ status: "connected" }} onIntent={vi.fn()} />);

    expect(screen.getByRole("menu", { name: "SettDoc menu" })).toBeVisible();
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Sync All",
      "Open App",
      "Quit",
    ]);
    expect(screen.getAllByRole("separator")).toHaveLength(2);
    expect(screen.queryByText(/settings|project|progress|mode/i)).not.toBeInTheDocument();
  });

  it("submits one Incremental Sync All request and no progress action", async () => {
    const user = userEvent.setup();
    const onIntent = vi.fn();
    renderWithFoundation(<MenuBarPreview snapshot={{ status: "connected" }} onIntent={onIntent} />);
    await user.click(screen.getByRole("menuitem", { name: "Sync All" }));
    expect(onIntent).toHaveBeenCalledOnce();
    expect(onIntent).toHaveBeenCalledWith({ type: "syncAll", mode: "incremental" });
  });

  it("routes Open App and Quit as presentation intents", async () => {
    const user = userEvent.setup();
    const onIntent = vi.fn();
    renderWithFoundation(<MenuBarPreview snapshot={{ status: "connected" }} onIntent={onIntent} />);
    await user.click(screen.getByRole("menuitem", { name: "Open App" }));
    await user.click(screen.getByRole("menuitem", { name: "Quit" }));
    expect(onIntent).toHaveBeenNthCalledWith(1, { type: "openApp" });
    expect(onIntent).toHaveBeenNthCalledWith(2, { type: "quit" });
  });

  it.each<[MenuBarOperatingStatus, string]>([
    ["connected", "Idle · Connected"],
    ["syncing", "Syncing"],
    ["paused", "Paused"],
    ["offline", "Offline"],
    ["storageUnavailable", "Storage Unavailable"],
    ["disconnected", "Disconnected"],
    ["unableToStart", "Unable to Start"],
  ])("maps %s to its concise native status", (status, label) => {
    expect(getMenuBarPresentation({ status }).status.label).toBe(label);
  });

  it("presents Paused as a neutral operating condition", () => {
    expect(getMenuBarPresentation({ status: "paused" }).status.tone).toBe("normal");
    renderWithFoundation(<MenuBarPreview snapshot={{ status: "paused" }} onIntent={vi.fn()} />);
    expect(screen.getByText("Paused").closest(".dn-menu-bar__status")).toHaveAttribute(
      "data-tone",
      "normal",
    );
  });

  it.each<MenuBarOperatingStatus>([
    "syncing",
    "paused",
    "offline",
    "storageUnavailable",
    "disconnected",
    "unableToStart",
  ])("prevents a duplicate or unavailable Sync All action while %s", (status) => {
    renderWithFoundation(<MenuBarPreview snapshot={{ status }} onIntent={vi.fn()} />);
    expect(screen.getByRole("menuitem", { name: "Sync All" })).toBeDisabled();
  });
});
