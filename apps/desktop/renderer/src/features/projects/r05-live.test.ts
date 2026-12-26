/*
 * Purpose: Checks r05 live behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { afterEach, expect, it, vi } from "vitest";
import { createDashboardLiveService } from "../dashboard/dashboard.live";
import { createProjectDetailsLiveService } from "../project-details/project-details.live";
import { createDetailedProgressLiveService } from "../detailed-progress/detailed-progress.live";

const project: DocNestDesktopProjectDetailsSnapshot = {
  projectKey: "root", title: "Project", notionRootUrl: "https://www.notion.so/root", tree: [],
  localPath: "/fake/Project", paused: false, storage: "available", connection: "connected", background: "running",
};
const idle: DocNestDesktopSyncSnapshot = { projectKey: "root", activity: "idle", activeMode: null, latestRun: null };
function harness(surface: "dashboard" | "details" | "progress") {
  let details = { ...project };
  let sync = { ...idle };
  let projects = [details];
  const dashboard = { getSnapshot: vi.fn(async () => ({ ...details, projects })), perform: vi.fn() };
  const api = { getSnapshot: vi.fn(async () => details), perform: vi.fn() };
  const syncApi = { getSnapshot: vi.fn(async () => sync), perform: vi.fn() };
  const service = surface === "dashboard" ? createDashboardLiveService(dashboard, syncApi)
    : surface === "details" ? createProjectDetailsLiveService("root", api, syncApi)
    : createDetailedProgressLiveService("root", api, syncApi);
  return { service, api, syncApi, dashboard,
    setSync(value: DocNestDesktopSyncSnapshot) { sync = value; },
    setCondition(value: Partial<DocNestDesktopProjectDetailsSnapshot>) { details = { ...details, ...value }; },
    setProjects(value: typeof projects) { projects = value; },
  };
}
afterEach(() => vi.useRealTimers());

it.each(["dashboard", "details", "progress"] as const)("%s carries current maintenance independently of historical success and clears it on recovery", async (surface) => {
  vi.useFakeTimers();
  const h = harness(surface);
  const latestRun: NonNullable<DocNestDesktopSyncSnapshot["latestRun"]> = {
    outcome: "success", completedAt: "2026-10-26T00:00:01Z", counts: { successful: 3, skipped: 0, failed: 0 }, retryAvailable: false,
  };
  h.setSync({ ...idle, latestRun, maintenance: { status: "unavailable", issues: [{ kind: "cleanup", scope: "maintenance", code: "STORAGE_UNAVAILABLE" }] } });
  const listener = vi.fn(); const off = h.service.subscribe(listener);
  const initial = await h.service.getSnapshot();
  const projectState = (value: typeof initial) => "projects" in value ? value.projects[0] : value;
  expect(projectState(initial)).toMatchObject({ maintenance: { status: "unavailable" }, latestRun: { outcome: "success", counts: { failed: 0 } } });
  h.setSync({ ...idle, latestRun, maintenance: null });
  await vi.advanceTimersByTimeAsync(1000);
  const recovered = projectState(listener.mock.calls.at(-1)![0].snapshot);
  expect(recovered.maintenance).toBeUndefined();
  expect(recovered.latestRun?.outcome).toBe("success");
  off();
});

it.each(["dashboard", "details", "progress"] as const)("%s observes idle → scheduled run → terminal and condition changes until unsubscription", async (surface) => {
  vi.useFakeTimers();
  const h = harness(surface);
  const listener = vi.fn();
  const unsubscribe = h.service.subscribe(listener);
  await h.service.getSnapshot();
  const current = () => {
    const snapshot = listener.mock.calls.at(-1)![0].snapshot;
    return surface === "dashboard" ? snapshot.projects[0] : snapshot;
  };
  h.setSync({ ...idle, activity: "syncing", activeMode: "full", progress: { stage: "Updating pages…", completed: 2, total: 4 } });
  await vi.advanceTimersByTimeAsync(1000);
  expect(current()).toMatchObject({ activity: "syncing", progress: { completed: 2, total: 4 } });
  h.setSync({ ...idle, latestRun: { outcome: "partialSuccess", completedAt: "2026-10-26T00:00:01Z", counts: { successful: 3, skipped: 0, failed: 1 }, retryAvailable: true,
    issues: [{ kind: "cleanup" }], issueCount: 1 } });
  await vi.advanceTimersByTimeAsync(1000);
  expect(current()).toMatchObject({ activity: "idle", latestRun: { outcome: "partialSuccess", issues: [{ kind: "cleanup" }] } });
  for (const [change, condition] of [
    [{ background: "paused" }, "pausedGlobally"],
    [{ connection: "disconnected" }, "offline"],
    [{ storage: "unavailable" }, "storageUnavailable"],
  ] as const) {
    h.setCondition(change);
    await vi.advanceTimersByTimeAsync(1000);
    expect(current().condition).toBe(condition);
  }
  unsubscribe();
  expect(vi.getTimerCount()).toBe(0);
  const calls = h.syncApi.getSnapshot.mock.calls.length;
  await vi.advanceTimersByTimeAsync(5000);
  expect(h.syncApi.getSnapshot).toHaveBeenCalledTimes(calls);
});

it("Dashboard refreshes registrations/removals without navigation", async () => {
  vi.useFakeTimers();
  const h = harness("dashboard");
  const listener = vi.fn(); const off = h.service.subscribe(listener);
  await h.service.getSnapshot();
  h.setProjects([]); await vi.advanceTimersByTimeAsync(1000);
  expect(listener.mock.calls.at(-1)![0].snapshot.projects).toEqual([]);
  h.setProjects([{ ...project, projectKey: "new", title: "New Project" }]);
  await vi.advanceTimersByTimeAsync(1000);
  expect(listener.mock.calls.at(-1)![0].snapshot.projects[0].key).toBe("new");
  off();
});

it.each(["dashboard", "details", "progress"] as const)("%s prevents a slow old read from replacing a newer read", async (surface) => {
  const h = harness(surface);
  let resolve!: (value: DocNestDesktopSyncSnapshot) => void;
  h.syncApi.getSnapshot.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
  const old = h.service.getSnapshot();
  await Promise.resolve(); await Promise.resolve();
  h.setSync({ ...idle, activity: "syncing", activeMode: "full" });
  const newer = await h.service.getSnapshot();
  resolve(idle);
  expect(await old).toEqual(newer);
  expect(await h.service.getSnapshot()).toEqual(newer);
});

it("Sync All skips paused projects and uses routine commands", async () => {
  const h = harness("dashboard");
  h.setProjects([project, { ...project, projectKey: "paused", paused: true }]);
  await h.service.getSnapshot();
  await createDashboardLiveService(h.dashboard, h.syncApi).perform({ type: "syncAll" });
  expect(h.syncApi.perform).toHaveBeenCalledExactlyOnceWith({ type: "requestSync", projectKey: "root" });
});

it.each(["dashboard", "details", "progress"] as const)("%s permits Cancel during a pending run and suppresses duplicate starts", async (surface) => {
  const h = harness(surface);
  await h.service.getSnapshot();
  let complete!: (value: DocNestDesktopSyncSnapshot) => void;
  h.syncApi.perform.mockImplementation((command) => command.type === "cancelProject"
    ? Promise.resolve(idle) : new Promise((done) => { complete = done; }));
  // Select the surface's typed intent API without changing its real implementation.
  const perform = h.service.perform as (intent: { type: string; projectKey?: string }) => Promise<void>;
  const start = surface === "progress" ? { type: "retryRun" } : { type: "syncProject", projectKey: "root" };
  const running = perform(start);
  await perform(start);
  expect(h.syncApi.perform).toHaveBeenCalledTimes(1);
  await perform(surface === "dashboard" ? { type: "cancelRun", projectKey: "root" } : { type: "cancelRun" });
  expect(h.syncApi.perform).toHaveBeenLastCalledWith({ type: "cancelProject", projectKey: "root" });
  complete(idle); await running;
});

it.each(["dashboard", "details", "progress"] as const)("%s bounds slow refreshes and never emits after unsubscribe", async (surface) => {
  vi.useFakeTimers();
  const h = harness(surface);
  await h.service.getSnapshot();
  let finish!: (value: DocNestDesktopSyncSnapshot) => void;
  h.syncApi.getSnapshot.mockImplementationOnce(() => new Promise((done) => { finish = done; }));
  const listener = vi.fn(); const off = h.service.subscribe(listener);
  await vi.advanceTimersByTimeAsync(5000);
  expect(h.syncApi.getSnapshot).toHaveBeenCalledTimes(2);
  off(); finish(idle);
  await vi.advanceTimersByTimeAsync(1000);
  expect(listener).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
