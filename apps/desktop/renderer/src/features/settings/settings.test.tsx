/*
 * Purpose: Checks settings behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { DocNestApp } from "../../app/DocNestApp";
import { createMockFrontendService } from "../../mocks";
import { renderWithFoundation } from "../../test/render";
import { Settings } from "./Settings";
import { SettingsController } from "./SettingsController";
import { settingsMockSnapshot } from "./settings.mock";
import type {
  SettingsEvent,
  SettingsIntent,
  SettingsSnapshot,
} from "./settings.types";

const forbiddenTerms = /\b(?:daemon|worker|localhost|IPC|preload|diagnostics?|Engine)\b/i;

describe("UI-03 Settings", () => {
  it("renders exactly the four approved groups with current values and safe controls", async () => {
    const service = createMockFrontendService<
      SettingsSnapshot,
      SettingsIntent,
      SettingsEvent
    >({ initialSnapshot: settingsMockSnapshot });

    const { container } = renderWithFoundation(
      <SettingsController service={service} onBack={vi.fn()} />,
    );

    expect(await screen.findByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
    expect(screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent)).toEqual([
      "Notion Connection",
      "Main Storage",
      "Background and Startup",
      "Updates",
    ]);
    expect(screen.getByText("Northstar Workspace")).toBeVisible();
    expect(screen.getByText("~/Documents/DocNest")).toBeVisible();
    expect(screen.getByRole("checkbox", { name: /Start at Login/ })).toBeChecked();
    expect(screen.getByText("1.4.0")).toBeVisible();
    expect(screen.getByText("1.5.0")).toBeVisible();
    expect(screen.getByLabelText("Replacement token")).toHaveAttribute("type", "password");
    expect(container).not.toHaveTextContent(forbiddenTerms);
  });

  it("routes every Settings action through the renderer service boundary", async () => {
    const user = userEvent.setup();
    const service = createMockFrontendService<
      SettingsSnapshot,
      SettingsIntent,
      SettingsEvent
    >({ initialSnapshot: settingsMockSnapshot });
    renderWithFoundation(<SettingsController service={service} onBack={vi.fn()} />);

    const tokenInput = await screen.findByLabelText("Replacement token");
    await user.type(tokenInput, "secret-token");
    await user.click(screen.getByRole("button", { name: "Update Token" }));
    await user.click(screen.getByRole("button", { name: "Copy Path" }));
    await user.click(screen.getByRole("button", { name: "Change Storage Location" }));
    await user.click(screen.getByRole("checkbox", { name: /Start at Login/ }));
    await user.click(screen.getByRole("button", { name: "Pause All" }));
    await user.click(screen.getByRole("button", { name: "Release Notes" }));

    await waitFor(() => {
      expect(service.performedIntents).toEqual([
        { type: "validateToken", token: "secret-token" },
        { type: "copyStoragePath" },
        { type: "changeStorageLocation" },
        { type: "setStartAtLogin", enabled: false },
        { type: "pauseAll" },
        { type: "reviewUpdate" },
      ]);
    });
  });

  it("keeps valid values visible when independent groups report failures", () => {
    const failureSnapshot: SettingsSnapshot = {
      connection: {
        status: "connected",
        workspaceName: "Northstar Workspace",
        validation: "invalidReplacement",
        hasInaccessibleProjects: true,
      },
      storage: {
        status: "unavailable",
        mainFolderPath: "~/Documents/DocNest",
      },
      background: {
        status: "unableToStart",
        startAtLogin: false,
      },
      updates: {
        status: "failed",
        currentVersion: "1.4.0",
      },
    };

    renderWithFoundation(
      <Settings snapshot={failureSnapshot} onBack={vi.fn()} onIntent={vi.fn()} />,
    );

    expect(screen.getByText("Token Was Not Updated")).toBeVisible();
    expect(screen.getByText("Some Projects Are Inaccessible")).toBeVisible();
    expect(screen.getAllByText("Storage Unavailable")).toHaveLength(2);
    expect(screen.getByText("Unable to Start")).toBeVisible();
    expect(screen.getByText("Could Not Check for Updates")).toBeVisible();
    expect(screen.getByText("Northstar Workspace")).toBeVisible();
    expect(screen.getByText("~/Documents/DocNest")).toBeVisible();
    expect(screen.getByText("1.4.0")).toBeVisible();
  });

  it("shows disconnected, validating, paused, and no-update states without new surfaces", () => {
    const onIntent = vi.fn();
    const { rerender } = renderWithFoundation(
      <Settings
        snapshot={{
          ...settingsMockSnapshot,
          connection: {
            status: "disconnected",
            validation: "idle",
            hasInaccessibleProjects: false,
          },
          background: { status: "paused", startAtLogin: false },
          updates: { status: "upToDate", currentVersion: "1.4.0" },
        }}
        onBack={vi.fn()}
        onIntent={onIntent}
      />,
    );

    expect(screen.getByText("Disconnected")).toBeVisible();
    expect(screen.getByRole("button", { name: "Connect" })).toBeDisabled();
    expect(screen.getByText("Paused")).toBeVisible();
    expect(screen.getByRole("button", { name: "Resume All" })).toBeVisible();
    expect(screen.getByText("Up to date")).toBeVisible();

    rerender(
      <Settings
        snapshot={{
          ...settingsMockSnapshot,
          connection: { ...settingsMockSnapshot.connection, status: "validating" },
        }}
        onBack={vi.fn()}
        onIntent={onIntent}
      />,
    );

    expect(screen.getAllByText("Validating…").length).toBeGreaterThan(0);
    expect(screen.getByLabelText("Replacement token")).toBeDisabled();
  });

  it("navigates from Dashboard to Settings and Back in the shared main-window shell", async () => {
    const user = userEvent.setup();
    renderWithFoundation(<DocNestApp />);

    await screen.findByRole("heading", { name: "Core Engineering Handbook" });
    await user.click(screen.getByRole("button", { name: "Settings" }));

    expect(await screen.findByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
    await user.click(screen.getByRole("button", { name: /Back/ }));
    expect(await screen.findByText("Dashboard")).toBeVisible();
  });
});
