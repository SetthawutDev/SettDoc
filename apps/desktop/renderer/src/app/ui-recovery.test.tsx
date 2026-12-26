/*
 * Purpose: Checks ui recovery behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { renderWithFoundation } from "../test/render";
import { Dashboard } from "../features/dashboard/Dashboard";
import { ProjectDetails } from "../features/project-details/ProjectDetails";
import { ProjectDetailsController } from "../features/project-details/ProjectDetailsController";
import { createProjectDetailsLiveService } from "../features/project-details/project-details.live";
import { createDashboardLiveService } from "../features/dashboard/dashboard.live";
import { createSettingsLiveService } from "../features/settings/settings.live";
import { SettingsController } from "../features/settings/SettingsController";
import { DocNestApp } from "./DocNestApp";
import type { LatestRun } from "../features/projects";

const failed: LatestRun = { outcome: "failed", when: "Yesterday", mode: "full", retryAvailable: true,
  counts: { successful: 0, skipped: 0, failed: 1 }, issues: [{ kind: "unknown", code: "network_failure" }] };
const desktopProject: DocNestDesktopProjectDetailsSnapshot = { projectKey: "qa", title: "Synthetic QA", localPath: "/synthetic/qa",
  notionRootUrl: "https://www.notion.so/qa", tree: [], paused: false, background: "running", connection: "connected", storage: "available" };
const settings: DocNestDesktopSettingsSnapshot = { mainFolderPath: "/synthetic", storageAvailable: true, globallyPaused: false,
  startAtLogin: false, appVersion: "1", connectionStatus: "connected", workspaceName: "Synthetic workspace", connectionValidation: "idle" };
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const idle: DocNestDesktopSyncSnapshot = { projectKey: "qa", activity: "idle", activeMode: null, latestRun: null };
afterEach(() => { delete window.docnest; vi.useRealTimers(); });

it.each([false, true].flatMap(global => [false, true].flatMap(project => [false, true].map(history => ({ global, project, history })))))(
  "keeps global=$global/project=$project/history=$history independent across manual controls and their reasons", ({ global, project, history }) => {
    const condition = global ? "pausedGlobally" as const : project ? "pausedProject" as const : "normal" as const;
    const onIntent = vi.fn();
    const state = { activity: "idle" as const, condition, projectPaused: project, ...(history ? { latestRun: failed } : {}) };
    const { rerender } = renderWithFoundation(<Dashboard snapshot={{ connection: "connected", storage: "available", background: global ? "paused" : "running",
      projects: [{ key: "qa", title: "Synthetic QA", localPath: "/synthetic/qa", ...state }] }} onIntent={onIntent} />);
    const card = screen.getByRole("region", { name: "Synthetic QA" });
    expect(card).not.toHaveTextContent("Auto Sync paused");
    if (history) expect(within(card).getAllByText("Failed", { exact: true })).toHaveLength(1);
    for (const name of ["Sync", "Choose sync mode", ...(history ? ["Retry"] : []), "Sync All"]) {
      const control = screen.getByRole("button", { name });
      expect(control)[project ? "toBeDisabled" : "toBeEnabled"]();
      if (project && name !== "Retry") expect(control).toHaveAccessibleDescription(/Project paused — Resume to sync/);
    }
    if (project) expect(within(card).getByRole("button", { name: "Resume" })).toBeEnabled();
    rerender(<ProjectDetails snapshot={{ ...desktopProject, ...state, localPath: "/synthetic/qa" }} onBack={vi.fn()} onIntent={onIntent} />);
    for (const name of ["Sync", "Choose sync mode", ...(history ? ["Retry"] : [])]) expect(screen.getByRole("button", { name }))[project ? "toBeDisabled" : "toBeEnabled"]();
    if (project) expect(screen.getByRole("button", { name: "Sync" })).toHaveAccessibleDescription(/Resume to sync/);
  });

it("keeps pause command sequences independent through live adapters and preserves every manual mode, Retry and Sync All", async () => {
  let global = false, paused = false;
  const projectSnapshot = () => ({ ...desktopProject, paused, background: global ? "paused" as const : "running" as const });
  const dashboardApi = { getSnapshot: vi.fn(async () => ({ connection: "connected" as const, storage: "available" as const,
    background: global ? "paused" as const : "running" as const, projects: [projectSnapshot()] })),
    perform: vi.fn(async (command: DocNestDesktopDashboardCommand) => { if (command.type === "setProjectPause") paused = command.paused; return dashboardApi.getSnapshot(); }) };
  const projectApi = { getSnapshot: vi.fn(async () => projectSnapshot()), perform: vi.fn(async (_key: string, command: DocNestDesktopProjectDetailsCommand) => {
    if (command.type === "setProjectPause") paused = command.paused;
    return projectSnapshot();
  }) };
  const settingsApi = { getSnapshot: vi.fn(async () => ({ ...settings, globallyPaused: global })), perform: vi.fn(async (command: DocNestDesktopSettingsCommand) => {
    if (command.type === "setGlobalPause") global = command.paused;
    return { ...settings, globallyPaused: global };
  }) };
  const sync = { getSnapshot: vi.fn(async () => idle), perform: vi.fn(async () => idle) };
  const dashboard = createDashboardLiveService(dashboardApi, sync), details = createProjectDetailsLiveService("qa", projectApi, sync);
  const preferences = createSettingsLiveService(settingsApi);
  await dashboard.perform({ type: "pauseProject", projectKey: "qa" });
  await preferences.perform({ type: "pauseAll" });
  await preferences.perform({ type: "resumeAll" });
  expect((await dashboard.getSnapshot()).projects[0].projectPaused).toBe(true);
  expect((await details.getSnapshot()).projectPaused).toBe(true);
  await dashboard.perform({ type: "syncAll" });
  await details.perform({ type: "syncProject", mode: "full" });
  expect(sync.perform).not.toHaveBeenCalled();
  await preferences.perform({ type: "pauseAll" });
  await details.perform({ type: "resumeProject" });
  expect((await details.getSnapshot()).condition).toBe("pausedGlobally");
  for (const mode of [undefined, "incremental", "refresh_hierarchy", "full"] as const) {
    await dashboard.getSnapshot();
    await dashboard.perform({ type: "syncProject", projectKey: "qa", mode });
    await details.perform({ type: "syncProject", mode });
    expect(sync.perform).toHaveBeenLastCalledWith(mode ? { type: "runProject", projectKey: "qa", mode } : { type: "requestSync", projectKey: "qa" });
  }
  await details.perform({ type: "retryProject" });
  expect(sync.perform).toHaveBeenLastCalledWith({ type: "retryProject", projectKey: "qa" });
  await dashboard.perform({ type: "syncAll" });
  expect(sync.perform).toHaveBeenLastCalledWith({ type: "requestSync", projectKey: "qa" });
  expect(global).toBe(true); expect(paused).toBe(false);
});

it.each(["dashboard", "details"] as const)("%s separates current activity and maintenance from historical diagnostics", surface => {
  const maintenance: DocNestSyncMaintenance = { status: "pending", issues: [{ kind: "cleanup", code: "STORAGE_WRITE_FAILED", scope: "maintenance" }] };
  const state = { activity: "syncing" as const, activeMode: "incremental" as const, condition: "pausedGlobally" as const, latestRun: failed, maintenance };
  if (surface === "dashboard") renderWithFoundation(<Dashboard snapshot={{ connection: "connected", storage: "available", background: "paused",
    projects: [{ key: "qa", title: "Synthetic QA", localPath: "/synthetic/qa", ...state }] }} onIntent={vi.fn()} />);
  else renderWithFoundation(<ProjectDetails snapshot={{ ...desktopProject, ...state, localPath: "/synthetic/qa" }} onBack={vi.fn()} onIntent={vi.fn()} />);
  expect(screen.getByLabelText("Synchronization status: Syncing · Incremental")).toBeVisible();
  expect(screen.getByText("Maintenance pending")).toBeVisible();
  const disclosure = screen.getByText("Latest completed synchronization issues");
  expect(disclosure.closest("details")).not.toHaveAttribute("open");
  const historical = screen.getByText("Latest completed synchronization: Sync failed with 1 issue");
  expect(historical).not.toBeVisible();
  fireEvent.click(disclosure);
  expect(historical).toBeVisible();
  expect(failed.issues).toEqual([{ kind: "unknown", code: "network_failure" }]);
});

it.each(["success", "failure"] as const)("Open Folder %s stays locally busy without a generic message or duplicate commands", async outcome => {
  const request = deferred<DocNestDesktopProjectDetailsSnapshot>();
  const api = { getSnapshot: vi.fn(async () => desktopProject), perform: vi.fn(() => request.promise) };
  const sync = { getSnapshot: vi.fn(async () => idle), perform: vi.fn() };
  renderWithFoundation(<ProjectDetailsController service={createProjectDetailsLiveService("qa", api, sync)} onBack={vi.fn()} />);
  await act(async () => {});
  const path = screen.getByLabelText("Synthetic QA local path");
  const elements = path.children.length;
  const open = within(path).getByRole("button", { name: "Open Folder" });
  fireEvent.click(open); fireEvent.click(open);
  expect(open).toBeDisabled(); expect(open).toHaveAttribute("aria-busy", "true");
  expect(path.children).toHaveLength(elements);
  expect(screen.queryByText(/Folder unavailable or request pending/)).toBeNull();
  expect(api.perform).toHaveBeenCalledExactlyOnceWith("qa", { type: "openProjectFolder" });
  await act(async () => outcome === "success" ? request.resolve(desktopProject) : request.reject(new Error("private path token native helper")));
  expect(open).toBeEnabled(); expect(open).toHaveAttribute("aria-busy", "false");
  if (outcome === "failure") expect(screen.getByRole("alert")).toHaveTextContent("Open folder could not be completed");
  else expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByText(/private path token/)).toBeNull();
  expect(screen.queryByText(/Folder opened/)).toBeNull();
});

it.each(["storage", "path"] as const)("Open Folder gives a stable specific reason for unavailable %s", cause => {
  renderWithFoundation(<ProjectDetails snapshot={{ ...desktopProject, activity: "idle", condition: cause === "storage" ? "storageUnavailable" : "normal",
    localPath: cause === "path" ? "Not configured" : desktopProject.localPath! }} onBack={vi.fn()} onIntent={vi.fn()} />);
  const open = within(screen.getByLabelText("Synthetic QA local path")).getByRole("button", { name: "Open Folder" });
  expect(open).toBeDisabled();
  expect(open).toHaveAccessibleDescription(cause === "path" ? /Choose a storage location/ : /Restore access/);
});

it("Settings keeps one shell through deferred failure, Retry and ready data", async () => {
  vi.useFakeTimers();
  const first = deferred<DocNestDesktopSettingsSnapshot>(), second = deferred<DocNestDesktopSettingsSnapshot>();
  const api = { getSnapshot: vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise), perform: vi.fn() };
  const back = vi.fn();
  const { container } = renderWithFoundation(<SettingsController service={createSettingsLiveService(api)} onBack={back} />);
  const main = screen.getByRole("main"), heading = screen.getByRole("heading", { name: "Settings" }), button = screen.getByRole("button", { name: /Back/ });
  expect(container.querySelector(".dn-settings-skeleton")).toBeNull();
  expect(screen.queryByRole("checkbox")).toBeNull();
  await act(async () => first.reject(new Error("private read error")));
  expect(screen.getByRole("alert")).toHaveTextContent("Settings could not be loaded");
  fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
  await act(async () => second.resolve(settings));
  expect(screen.getByLabelText("Replacement token")).toHaveValue("");
  expect(screen.getByRole("main")).toBe(main); expect(screen.getByRole("heading", { name: "Settings" })).toBe(heading);
  expect(screen.getByRole("button", { name: /Back/ })).toBe(button);
  expect(vi.getTimerCount()).toBe(0);
  fireEvent.click(button); expect(back).toHaveBeenCalledOnce();
});

it("navigates immediately with fresh Settings after external pause changes and clears replacement input on leaving", async () => {
  vi.useFakeTimers();
  let global = false;
  const settingsApi = { getSnapshot: vi.fn(async () => ({ ...settings, globallyPaused: global })), perform: vi.fn() };
  window.docnest = { dashboard: { getSnapshot: vi.fn(async () => ({ connection: "connected", storage: "available", background: global ? "paused" : "running", projects: [] })), perform: vi.fn() },
    sync: { getSnapshot: vi.fn(), perform: vi.fn() }, settings: settingsApi } as unknown as NonNullable<Window["docnest"]>;
  const { container } = renderWithFoundation(<DocNestApp />);
  await act(async () => vi.advanceTimersByTime(450));
  fireEvent.click(screen.getByRole("button", { name: "Settings" })); await act(async () => {});
  fireEvent.change(screen.getByLabelText("Replacement token"), { target: { value: "synthetic-unsaved" } });
  expect(screen.getByText("Automatic work is enabled")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /Back/ })); await act(async () => vi.advanceTimersByTime(450));
  global = true;
  fireEvent.click(screen.getByRole("button", { name: "Settings" })); await act(async () => {});
  expect(screen.getByText("Automatic work is paused")).toBeVisible();
  expect(screen.getByLabelText("Replacement token")).toHaveValue("");
  expect(settingsApi.getSnapshot).toHaveBeenCalledTimes(3);
  expect(container.querySelector(".dn-settings-skeleton")).toBeNull();
  expect(screen.queryByText("Reading settings…")).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
});
