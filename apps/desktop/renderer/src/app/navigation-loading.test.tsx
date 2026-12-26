/*
 * Purpose: Checks navigation loading behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { act, fireEvent, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { renderWithFoundation } from "../test/render";
import { SettingsController } from "../features/settings/SettingsController";
import { createSettingsLiveService } from "../features/settings/settings.live";
import { ProjectDetailsController } from "../features/project-details/ProjectDetailsController";
import { projectDetailsMockSnapshot } from "../features/project-details/project-details.mock";
import { Dashboard } from "../features/dashboard/Dashboard";
import { dashboardMockSnapshot } from "../features/dashboard/dashboard.mock";

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const settings: DocNestDesktopSettingsSnapshot = { mainFolderPath: "/synthetic", storageAvailable: true,
  globallyPaused: true, startAtLogin: false, appVersion: "1", connectionStatus: "disconnected", workspaceName: null, connectionValidation: "idle" };

it("renders prefetched Settings synchronously and keeps fields through refresh failure and Retry", async () => {
  const refresh = deferred<DocNestDesktopSettingsSnapshot>();
  const api = { getSnapshot: vi.fn().mockResolvedValueOnce(settings).mockReturnValueOnce(refresh.promise).mockResolvedValue(settings), perform: vi.fn() };
  const service = createSettingsLiveService(api);
  await service.getSnapshot();
  renderWithFoundation(<SettingsController service={service} onBack={vi.fn()} />);
  const input = screen.getByLabelText("Notion integration token");
  expect(screen.queryByText("Reading settings…")).toBeNull();
  fireEvent.change(input, { target: { value: "synthetic-unsaved" } });
  await act(async () => refresh.reject(new Error("private read detail")));
  expect(screen.getByRole("alert")).toHaveTextContent("Settings could not be loaded");
  expect(screen.getByLabelText("Notion integration token")).toBe(input);
  expect(input).toHaveValue("synthetic-unsaved");
  fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
  await act(async () => {});
  expect(screen.queryByRole("alert")).toBeNull();
  expect(input).toHaveValue("synthetic-unsaved");
});

it("shows known project content immediately while only the local mirror waits, then supports error recovery", async () => {
  const request = deferred<typeof projectDetailsMockSnapshot>();
  const getSnapshot = vi.fn().mockReturnValueOnce(request.promise).mockResolvedValue(projectDetailsMockSnapshot);
  const seed = { ...projectDetailsMockSnapshot, notionRootUrl: "", tree: [] };
  const { container } = renderWithFoundation(<ProjectDetailsController initialSnapshot={seed}
    service={{ getSnapshot, perform: vi.fn(), subscribe: () => () => {} }} onBack={vi.fn()} />);
  expect(screen.getByRole("heading", { name: seed.title })).toBeVisible();
  expect(screen.getByRole("heading", { name: "Local mirror" })).toBeVisible();
  expect(screen.getByText("Loading Local mirror…")).toBeVisible();
  expect(container.querySelector(".dn-loading-page")).toBeNull();
  expect(screen.queryByText("Notion root URL")).toBeNull();
  await act(async () => request.reject(new Error("private path")));
  expect(screen.getByRole("alert")).toHaveTextContent("Local mirror could not be loaded");
  expect(screen.getByRole("heading", { name: seed.title })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
  await act(async () => {});
  expect(screen.getByText("Notion root URL")).toBeVisible();
  expect(screen.queryByText("Loading Local mirror…")).toBeNull();
});

it("keeps disconnected status and navbar Settings without a status-bar action", () => {
  const onIntent = vi.fn();
  renderWithFoundation(<Dashboard snapshot={{ ...dashboardMockSnapshot, connection: "disconnected" }} onIntent={onIntent} />);
  const summary = screen.getByRole("region", { name: "Connection and background summary" });
  expect(within(summary).getByText("Disconnected")).toBeVisible();
  expect(within(summary).queryByRole("button")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  expect(onIntent).toHaveBeenCalledWith({ type: "openSettings" });
});
