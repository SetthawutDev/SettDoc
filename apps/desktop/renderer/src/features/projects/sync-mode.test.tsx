/*
 * Purpose: Checks sync mode behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ProjectCard } from "../dashboard/ProjectCard";
import { ProjectDetails } from "../project-details/ProjectDetails";
import { DetailedProgress } from "../detailed-progress/DetailedProgress";
import { createDashboardLiveService } from "../dashboard/dashboard.live";
import { createProjectDetailsLiveService } from "../project-details/project-details.live";
import { createDetailedProgressLiveService } from "../detailed-progress/detailed-progress.live";
import { mapDesktopProjectSyncSnapshot } from "./project-sync.live";
import type { LatestRun, ProjectActivity, ProjectCondition } from "./project-sync.types";
import type { SyncMode } from "./sync-mode";

const modes = [
  [undefined, "Auto (Recommended)"], ["incremental", "Incremental"],
  ["refresh_hierarchy", "Refresh Hierarchy"], ["full", "Full Sync"],
] as const;
type Surface = "card" | "details" | "progress";
const project: DocNestDesktopProjectDetailsSnapshot = {
  projectKey: "qa", title: "QA", notionRootUrl: "https://www.notion.so/qa", localPath: "/qa",
  tree: [], paused: false, connection: "connected", background: "paused", storage: "available",
};
const latest: NonNullable<DocNestDesktopSyncSnapshot["latestRun"]> = {
  mode: "refresh_hierarchy", outcome: "success", completedAt: "2026-10-29T00:00:00Z",
  counts: { successful: 17, skipped: 3, failed: 0 }, retryAvailable: true,
};
const idle: DocNestDesktopSyncSnapshot = { projectKey: "qa", activity: "idle", activeMode: null, latestRun: latest };

function harness(surface: Surface, initial = idle, projectOverrides: Partial<typeof project> = {}) {
  let sync = initial;
  const currentProject = { ...project, ...projectOverrides };
  const syncApi = {
    getSnapshot: vi.fn(async () => sync),
    perform: vi.fn(async (_command: DocNestDesktopSyncCommand) => sync),
  };
  const api = { getSnapshot: vi.fn(async () => currentProject), perform: vi.fn(async () => currentProject) };
  const dashboardApi = {
    getSnapshot: vi.fn(async () => ({ ...currentProject, projects: [currentProject] })),
    perform: vi.fn(async () => ({ ...currentProject, projects: [currentProject] })),
  };
  const dashboard = createDashboardLiveService(dashboardApi, syncApi);
  const details = createProjectDetailsLiveService("qa", api, syncApi);
  const progress = createDetailedProgressLiveService("qa", api, syncApi);
  return {
    syncApi, api, dashboardApi,
    setSync(next: DocNestDesktopSyncSnapshot) { sync = next; },
    read: () => surface === "card" ? dashboard.getSnapshot().then(s => s.projects[0]) :
      surface === "details" ? details.getSnapshot() : progress.getSnapshot(),
    start: (mode?: SyncMode) => surface === "card" ? dashboard.perform({ type: "syncProject", projectKey: "qa", ...(mode ? { mode } : {}) }) :
      details.perform({ type: "syncProject", ...(mode ? { mode } : {}) }),
    retry: () => surface === "card" ? dashboard.perform({ type: "retryProject", projectKey: "qa" }) :
      surface === "details" ? details.perform({ type: "retryProject" }) : progress.perform({ type: "retryRun" }),
    cancel: () => surface === "card" ? dashboard.perform({ type: "cancelRun", projectKey: "qa" }) :
      surface === "details" ? details.perform({ type: "cancelRun" }) : progress.perform({ type: "cancelRun" }),
    subscribe: (listener: (snapshot: State) => void) => surface === "card" ? dashboard.subscribe(e => listener(e.snapshot.projects[0])) :
      surface === "details" ? details.subscribe(e => listener(e.snapshot)) : progress.subscribe(e => listener(e.snapshot)),
    syncAll: () => dashboard.perform({ type: "syncAll" }),
  };
}
interface State {
  activity: ProjectActivity;
  condition: ProjectCondition;
  activeMode?: SyncMode | null;
  latestRun?: LatestRun;
  cancelable?: boolean;
}
function view(surface: Surface, state: State, start = (_mode?: SyncMode) => {}) {
  const onIntent = vi.fn();
  if (surface === "card") return <ProjectCard project={{ key: "qa", title: "QA", localPath: "/qa", ...state }}
    onIntent={intent => intent.type === "syncProject" ? start(intent.mode) : onIntent(intent)} />;
  if (surface === "details") return <ProjectDetails snapshot={{ ...project, localPath: "/qa", ...state }} onBack={vi.fn()}
    onIntent={intent => intent.type === "syncProject" ? start(intent.mode) : onIntent(intent)} />;
  return <DetailedProgress snapshot={{ projectName: "QA", elapsedTime: "00:31", ...state }} onClose={vi.fn()} onIntent={onIntent} />;
}

describe.each(["card", "details"] as const)("%s manual mode selection", surface => {
  it.each(modes)("sends the existing IPC for %s from the menu while Auto-Sync is paused", async (mode, label) => {
    const h = harness(surface);
    const user = userEvent.setup();
    const listener = vi.fn();
    const unsubscribe = h.subscribe(listener);
    render(view(surface, await h.read(), h.start));
    await user.click(screen.getByRole("button", { name: "Choose sync mode" }));
    await user.click(screen.getByRole("menuitem", { name: label }));
    await waitFor(() => expect(h.syncApi.perform).toHaveBeenCalledWith(mode
      ? { type: "runProject", projectKey: "qa", mode }
      : { type: "requestSync", projectKey: "qa" }));
    expect(h.syncApi.perform).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0][0]).toMatchObject({ activity: "syncing", activeMode: null, latestRun: { mode: "refresh_hierarchy" } });
    expect(h.api.perform).not.toHaveBeenCalled();
    expect(h.dashboardApi.perform).not.toHaveBeenCalled();
    // A subsequent main-button request is still Auto.
    await user.click(screen.getByRole("button", { name: "Sync" }));
    await waitFor(() => expect(h.syncApi.perform).toHaveBeenLastCalledWith({ type: "requestSync", projectKey: "qa" }));
    unsubscribe();
  });

  it.each([undefined, "incremental", "refresh_hierarchy", "full"] as const)("blocks unavailable and duplicate requests for %s", async mode => {
    for (const overrides of [{ paused: true }, { storage: "unavailable" }, { connection: "disconnected" }] as const) {
      const h = harness(surface, idle, overrides);
      await h.start(mode);
      expect(h.syncApi.perform).not.toHaveBeenCalled();
    }
    const h = harness(surface);
    await h.read();
    let finish!: () => void;
    h.syncApi.perform.mockImplementation(() => new Promise(resolve => { finish = () => resolve(idle); }));
    const pending = h.start(mode);
    await h.start("full");
    await h.retry();
    if (surface === "card") await h.syncAll();
    expect(h.syncApi.perform).toHaveBeenCalledTimes(1);
    finish(); await pending;
    h.setSync({ ...idle, activity: "syncing", activeMode: "full" });
    await h.read();
    await h.start(mode);
    expect(h.syncApi.perform).toHaveBeenCalledTimes(1);
  });

  it.each(["offline", "storageUnavailable", "pausedProject"] as const)("disables both controls for %s", condition => {
    render(view(surface, { activity: "idle", condition }));
    expect(screen.getByRole("button", { name: "Sync" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Choose sync mode" })).toBeDisabled();
  });
});

describe.each(["card", "details", "progress"] as const)("%s actual execution mode", surface => {
  it.each(modes.slice(1))("renders active and completed %s separately", (mode, label) => {
    const run: LatestRun = { mode, outcome: "success", when: "Today", counts: latest.counts };
    const result = render(view(surface, { activity: "syncing", condition: "pausedGlobally", activeMode: mode, latestRun: { ...run, mode: "full" } }));
    expect(screen.getByLabelText(`Synchronization status: Syncing · ${label}`)).toBeVisible();
    result.rerender(view(surface, { activity: "idle", condition: "normal", activeMode: null, latestRun: run }));
    expect(screen.getByLabelText("Synchronization status: Synced")).toBeVisible();
    expect(screen.getByText(new RegExp(label))).toBeVisible();
  });

  it("never uses a previous run's mode for a determining or unknown run", () => {
    const previous: LatestRun = { mode: "full", outcome: "success", when: "Today", counts: latest.counts };
    const result = render(view(surface, { activity: "syncing", condition: "normal", activeMode: null, latestRun: previous }));
    expect(screen.getByLabelText("Synchronization status: Determining mode…")).toBeVisible();
    expect(screen.queryByLabelText(/Synchronization status:.*Full Sync/)).toBeNull();
    result.rerender(view(surface, { activity: "idle", condition: "normal", latestRun: { ...previous, mode: undefined } }));
    for (const label of ["Incremental", "Refresh Hierarchy", "Full Sync"]) expect(screen.queryByText(new RegExp(label))).toBeNull();
  });

  it("follows backend Incremental-to-Full upgrades through completion", async () => {
    const h = harness(surface, { ...idle, activity: "syncing", activeMode: "incremental" });
    const rendered = render(view(surface, await h.read()));
    expect(screen.getByLabelText("Synchronization status: Syncing · Incremental")).toBeVisible();
    h.setSync({ ...idle, activity: "syncing", activeMode: "full", progress: { completed: 1, total: 20, stage: "Synchronizing pages…" } });
    rendered.rerender(view(surface, await h.read()));
    expect(screen.getByLabelText("Synchronization status: Syncing · Full Sync")).toBeVisible();
    expect(screen.queryByLabelText(/Synchronization status:.*Incremental/)).toBeNull();
    h.setSync({ ...idle, latestRun: { ...latest, mode: "full" } });
    rendered.rerender(view(surface, await h.read()));
    expect(screen.getByText(/Full Sync/)).toBeVisible();
    expect(screen.getByLabelText("Synchronization status: Synced")).toBeVisible();
  });

  it("clears stale active mode before Retry and preserves existing Retry/Cancel commands", async () => {
    const h = harness(surface, { ...idle, activeMode: "full" });
    await h.read();
    const listener = vi.fn();
    const unsubscribe = h.subscribe(listener);
    await h.retry();
    expect(h.syncApi.perform).toHaveBeenLastCalledWith({ type: "retryProject", projectKey: "qa" });
    expect(listener.mock.calls[0][0]).toMatchObject({ activity: "syncing", activeMode: null, latestRun: { mode: "refresh_hierarchy" } });
    h.setSync({ ...idle, activity: "syncing", activeMode: "full" });
    await h.read();
    await h.cancel();
    expect(h.syncApi.perform).toHaveBeenLastCalledWith({ type: "cancelProject", projectKey: "qa" });
    unsubscribe();
  });
});

it("preserves latest mode without creating a default for legacy results", () => {
  expect(mapDesktopProjectSyncSnapshot(idle).latestRun?.mode).toBe("refresh_hierarchy");
  expect(mapDesktopProjectSyncSnapshot({ ...idle, latestRun: { ...latest, mode: undefined } }).latestRun?.mode).toBeUndefined();
});

it("keeps Sync All automatic after an explicit request", async () => {
  const h = harness("card");
  await h.start("full");
  await h.syncAll();
  expect(h.syncApi.perform.mock.calls.map(([command]) => command)).toEqual([
    { type: "runProject", projectKey: "qa", mode: "full" },
    { type: "requestSync", projectKey: "qa" },
  ]);
});
