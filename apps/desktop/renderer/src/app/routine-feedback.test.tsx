/*
 * Purpose: Checks routine feedback behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DashboardController } from "../features/dashboard/DashboardController";
import { createDashboardLiveService } from "../features/dashboard/dashboard.live";
import { DetailedProgressController } from "../features/detailed-progress/DetailedProgressController";
import { detailedProgressMockSnapshot } from "../features/detailed-progress/detailed-progress.mock";
import { SettingsController } from "../features/settings/SettingsController";
import { Settings } from "../features/settings/Settings";
import { createSettingsLiveService } from "../features/settings/settings.live";
import { settingsMockSnapshot } from "../features/settings/settings.mock";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
const idle: DocNestDesktopSyncSnapshot = { projectKey: "p", activity: "idle", activeMode: null, latestRun: null };
const dashboard: DocNestDesktopDashboardSnapshot = { connection: "connected", background: "running", storage: "available", projects: [{ projectKey: "p", title: "Project", localPath: "/mirror/p", paused: false }] };
afterEach(() => { vi.useRealTimers(); delete window.docnest; });

it.each(["Sync", "Sync All"])("keeps %s guarded during long-running progress updates with no visible routine banner", async (label) => {
  vi.useFakeTimers();
  let state = idle;
  const gate = deferred<DocNestDesktopSyncSnapshot>();
  const perform = vi.fn(() => gate.promise);
  const service = createDashboardLiveService({ getSnapshot: async () => dashboard, perform: vi.fn() }, { getSnapshot: async () => state, perform });
  render(<DashboardController service={service} />); await act(async () => vi.advanceTimersByTime(450));
  fireEvent.click(screen.getByRole("button", { name: label }));
  const status = screen.getByRole("status");
  expect(status).toHaveTextContent(label === "Sync" ? "Start sync…" : "Sync all…");
  expect(status).toHaveAttribute("data-announcement-only", "true");
  expect(screen.getByRole("button", { name: "Starting…" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Starting…" }));
  expect(perform).toHaveBeenCalledTimes(1);
  for (const completed of [1, 4, 8]) {
    state = { ...idle, activity: "syncing", activeMode: "incremental", progress: { completed, total: 10, stage: "Writing Markdown" } };
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(screen.getByLabelText("Synchronization status: Syncing · Incremental")).toBeVisible();
    expect(screen.getByRole("progressbar")).toHaveAttribute("value", String(completed));
    expect(status).toHaveAttribute("data-announcement-only", "true");
    fireEvent.click(screen.getByRole("button", { name: "Starting…" }));
    expect(perform).toHaveBeenCalledTimes(1);
  }
  // Logical sync failure is returned as a snapshot, preserving REL-02 diagnostics.
  state = { ...idle, latestRun: { outcome: "failed", completedAt: "2026-10-29T10:00:00Z", mode: "incremental", counts: { successful: 0, skipped: 0, failed: 1 }, issueCount: 1, issues: [{ kind: "inaccessible" }], retryAvailable: true } };
  await act(async () => { gate.resolve(state); });
  expect(screen.getByText("Latest completed synchronization: Sync failed with 1 issue")).toBeVisible();
  expect(screen.getByText(/Check that the page is shared/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Retry" })).toBeEnabled();
  expect(status).toBeEmptyDOMElement();
});

it.each(["Retry", "Cancel"])("announces %s pending without a banner and blocks duplicate requests", async (label) => {
  const gate = deferred<void>(), perform = vi.fn(() => gate.promise);
  const snapshot = label === "Cancel" ? detailedProgressMockSnapshot : {
    ...detailedProgressMockSnapshot, activity: "idle" as const, progress: undefined,
    latestRun: { outcome: "failed" as const, when: "Earlier", counts: { successful: 0, skipped: 0, failed: 1 }, retryAvailable: true },
  };
  render(<DetailedProgressController service={{ getSnapshot: async () => snapshot, perform, subscribe: () => () => {} }} onClose={vi.fn()} />);
  await screen.findByRole("button", { name: label });
  fireEvent.click(screen.getByRole("button", { name: label }));
  expect(screen.getByRole("status")).toHaveTextContent("Progress…");
  expect(screen.getByRole("status")).toHaveAttribute("data-announcement-only", "true");
  expect(screen.getByRole("button", { name: label })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: label }));
  expect(perform).toHaveBeenCalledTimes(1);
  await act(async () => { gate.resolve(); });
});

it.each([true, false])("confirms global pause=%s through Settings without routine success feedback", async (paused) => {
  const gate = deferred<DocNestDesktopSettingsSnapshot>();
  const state: DocNestDesktopSettingsSnapshot = { mainFolderPath: "/mirror", storageAvailable: true, globallyPaused: paused, startAtLogin: false, appVersion: "1", connectionStatus: "connected", workspaceName: null, connectionValidation: "idle" };
  const perform = vi.fn(() => gate.promise);
  render(<SettingsController service={createSettingsLiveService({ getSnapshot: async () => state, perform })} onBack={vi.fn()} />);
  await screen.findByRole("button", { name: paused ? "Resume All" : "Pause All" });
  fireEvent.click(screen.getByRole("button", { name: paused ? "Resume All" : "Pause All" }));
  expect(screen.getByRole("status")).toHaveAttribute("data-announcement-only", "true");
  expect(screen.getByRole("button", { name: "Saving…" })).toBeDisabled();
  expect(screen.getByText(paused ? "Automatic work is paused" : "Automatic work is enabled")).toBeVisible();
  expect(perform).toHaveBeenCalledExactlyOnceWith({ type: "setGlobalPause", paused: !paused });
  await act(async () => { gate.resolve({ ...state, globallyPaused: !paused }); });
  expect(screen.getByText(paused ? "Automatic work is enabled" : "Automatic work is paused")).toBeVisible();
  expect(screen.getByRole("status")).toBeEmptyDOMElement();
  expect(screen.queryByText(/Automatic work (paused|resumed)\./)).toBeNull();
});

it("presents the token-required error once, associates it with the input and clears it on edit", () => {
  const onIntent = vi.fn();
  render(<Settings snapshot={settingsMockSnapshot} onBack={vi.fn()} onIntent={onIntent} />);
  const input = screen.getByLabelText("Replacement token");
  fireEvent.submit(input.closest("form")!);
  expect(screen.getAllByText("Enter a Notion integration token.")).toHaveLength(1);
  expect(screen.getByRole("alert")).toHaveTextContent("Enter a Notion integration token.");
  expect(input).toHaveAttribute("aria-invalid", "true");
  expect(input).toHaveAccessibleDescription("Enter a Notion integration token.");
  expect(onIntent).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "test-token" } });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(input).toHaveAttribute("aria-invalid", "false");
});
