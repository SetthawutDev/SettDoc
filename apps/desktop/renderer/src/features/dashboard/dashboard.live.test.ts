/*
 * Purpose: Checks dashboard.live behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { describe, expect, it, vi } from "vitest";
import {
  createDashboardLiveService,
  mapDesktopDashboardSnapshot,
  type DesktopDashboardApi,
} from "./dashboard.live";
import type { DashboardIntent } from "./dashboard.types";
import type { DesktopSyncApi } from "../projects";

const desktopSnapshot: DocNestDesktopDashboardSnapshot = {
  connection: "connected",
  background: "running",
  storage: "available",
  projects: [
    {
      projectKey: "project-1",
      title: "Project One",
      localPath: null,
      paused: false,
    },
  ],
};

function createApi(snapshot = desktopSnapshot) {
  return {
    getSnapshot: vi.fn().mockResolvedValue(snapshot),
    perform: vi.fn().mockResolvedValue(snapshot),
  } satisfies DesktopDashboardApi;
}

const idleSyncSnapshot: DocNestDesktopSyncSnapshot = {
  projectKey: "project-1",
  activity: "idle",
  activeMode: null,
  latestRun: null,
};

function createSyncApi(snapshot = idleSyncSnapshot) {
  return {
    getSnapshot: vi.fn(async (projectKey: string) => ({ ...snapshot, projectKey })),
    perform: vi.fn(async (command: DocNestDesktopSyncCommand) => ({
      ...snapshot,
      projectKey: command.projectKey,
    })),
  } satisfies DesktopSyncApi;
}

describe("dashboard live service", () => {
  it("maps a desktop snapshot", () => {
    expect(mapDesktopDashboardSnapshot(desktopSnapshot)).toEqual({
      connection: "connected",
      background: "running",
      storage: "available",
      projects: [
        {
          key: "project-1",
          title: "Project One",
          localPath: "Not configured",
          activity: "idle",
          condition: "normal",
        },
      ],
    });
  });

  it.each([
    ["storage", { storage: "unavailable", connection: "disconnected", background: "paused" }, "storageUnavailable"],
    ["connection", { connection: "disconnected", background: "paused" }, "offline"],
    ["background", { background: "paused" }, "pausedGlobally"],
    ["project pause", {}, "pausedProject"],
  ] as const)("applies %s condition precedence", (_name, overrides, condition) => {
    const snapshot: DocNestDesktopDashboardSnapshot = {
      ...desktopSnapshot,
      ...overrides,
      projects: [{ ...desktopSnapshot.projects[0], paused: true }],
    };

    expect(mapDesktopDashboardSnapshot(snapshot).projects[0].condition).toBe(condition);
  });

  it.each([
    [{ type: "copyPath", projectKey: "project-1" }, { type: "copyProjectPath", projectKey: "project-1" }],
    [{ type: "openFolder", projectKey: "project-1" }, { type: "openProjectFolder", projectKey: "project-1" }],
    [{ type: "pauseProject", projectKey: "project-1" }, { type: "setProjectPause", projectKey: "project-1", paused: true }],
    [{ type: "resumeProject", projectKey: "project-1" }, { type: "setProjectPause", projectKey: "project-1", paused: false }],
  ] as const)("maps $type", async (intent, command) => {
    const api = createApi();
    const service = createDashboardLiveService(api, createSyncApi());

    await service.perform(intent);

    expect(api.perform).toHaveBeenCalledWith(command);
  });

  it("emits snapshotChanged after a supported intent", async () => {
    const api = createApi();
    const service = createDashboardLiveService(api, createSyncApi());
    const listener = vi.fn();
    service.subscribe(listener);

    await service.perform({ type: "copyPath", projectKey: "project-1" });

    expect(listener).toHaveBeenCalledWith({
      type: "snapshotChanged",
      snapshot: {
        ...mapDesktopDashboardSnapshot(desktopSnapshot),
        projects: mapDesktopDashboardSnapshot(desktopSnapshot).projects.map((project) => ({ ...project, activeMode: null, cancelable: false })),
      },
    });
  });

  it("refreshes the desktop snapshot on every getSnapshot call", async () => {
    const refreshedDesktopSnapshot: DocNestDesktopDashboardSnapshot = {
      ...desktopSnapshot,
      projects: [
        ...desktopSnapshot.projects,
        {
          projectKey: "project-2",
          title: "Project Two",
          localPath: "/Users/example/Documents/DocNest/project-two",
          paused: false,
        },
      ],
    };
    const api = {
      getSnapshot: vi.fn()
        .mockResolvedValueOnce(desktopSnapshot)
        .mockResolvedValueOnce(refreshedDesktopSnapshot),
      perform: vi.fn().mockResolvedValue(refreshedDesktopSnapshot),
    } satisfies DesktopDashboardApi;
    const service = createDashboardLiveService(api, createSyncApi());

    expect(await service.getSnapshot()).toEqual({ ...mapDesktopDashboardSnapshot(desktopSnapshot), projects: mapDesktopDashboardSnapshot(desktopSnapshot).projects.map((project) => ({ ...project, activeMode: null, cancelable: false })) });
    expect(await service.getSnapshot()).toEqual(
      { ...mapDesktopDashboardSnapshot(refreshedDesktopSnapshot), projects: mapDesktopDashboardSnapshot(refreshedDesktopSnapshot).projects.map((project) => ({ ...project, activeMode: null, cancelable: false })) },
    );
    expect(api.getSnapshot).toHaveBeenCalledTimes(2);
  });

  it("merges project sync state", async () => {
    const syncApi = createSyncApi({
      projectKey: "project-1",
      activity: "syncing",
      activeMode: "full",
      progress: { completed: 17, total: 42, stage: "Synchronizing pages…" },
      latestRun: {
        outcome: "partialSuccess",
        completedAt: "2026-10-02T12:00:00.000Z",
        counts: { successful: 2, skipped: 1, failed: 1 },

        retryAvailable: true,
      },
    });
    const service = createDashboardLiveService(createApi({ ...desktopSnapshot, projects: desktopSnapshot.projects.map((project) => ({ ...project, hasUnresolvedConflict: true })) }), syncApi);

    expect((await service.getSnapshot()).projects[0]).toMatchObject({
      activity: "syncing",
      condition: "normal",
      latestRun: {
        outcome: "partialSuccess",
        when: "2026-10-02T12:00:00.000Z",
        counts: { successful: 2, skipped: 1, failed: 1 },
      },
      progress: { kind: "determinate", completed: 17, total: 42, stage: "Synchronizing pages…" },
    });
  });

  it("emits local syncing and maps the syncProject command", async () => {
    const finalSyncSnapshot: DocNestDesktopSyncSnapshot = {
      projectKey: "project-1",
      activity: "idle",
      activeMode: null,
      latestRun: {
        outcome: "success",
        completedAt: "2026-10-02T12:00:00.000Z",
        counts: { successful: 1, skipped: 0, failed: 0 },

        retryAvailable: false,
      },
    };
    let resolvePerform!: (snapshot: DocNestDesktopSyncSnapshot) => void;
    const syncApi = {
      getSnapshot: vi.fn()
        .mockResolvedValueOnce(idleSyncSnapshot)
        .mockResolvedValue(finalSyncSnapshot),
      perform: vi.fn(() => new Promise<DocNestDesktopSyncSnapshot>((resolve) => {
        resolvePerform = resolve;
      })),
    } satisfies DesktopSyncApi;
    const service = createDashboardLiveService(createApi(), syncApi);
    const listener = vi.fn();
    await service.getSnapshot();
    service.subscribe(listener);

    const pending = service.perform({
      type: "syncProject",
      projectKey: "project-1",

    });

    expect(syncApi.perform).toHaveBeenCalledWith({
      type: "requestSync",
      projectKey: "project-1",

    });
    expect(listener.mock.calls[0][0].snapshot.projects[0]).toMatchObject({
      activity: "syncing",
      progress: { kind: "indeterminate", stage: "Synchronizing…" },
    });

    resolvePerform(finalSyncSnapshot);
    await pending;

    expect(listener.mock.calls[1][0].snapshot.projects[0]).toMatchObject({
      activity: "idle",
      activeMode: null, cancelable: false,
      latestRun: { outcome: "success" },
    });
  });

  it("runs syncAll sequentially in dashboard order", async () => {
    const twoProjectSnapshot: DocNestDesktopDashboardSnapshot = {
      ...desktopSnapshot,
      projects: [
        desktopSnapshot.projects[0],
        {
          projectKey: "project-2",
          title: "Project Two",
          localPath: null,
          paused: false,
        },
      ],
    };
    let active = 0;
    let maximumActive = 0;
    const order: string[] = [];
    const syncApi = {
      getSnapshot: vi.fn(async (projectKey: string) => ({
        ...idleSyncSnapshot,
        projectKey,
      })),
      perform: vi.fn(async (command: DocNestDesktopSyncCommand) => {
        active += 1;
        maximumActive = Math.max(maximumActive, active);
        order.push(command.projectKey);
        await Promise.resolve();
        active -= 1;
        return { ...idleSyncSnapshot, projectKey: command.projectKey };
      }),
    } satisfies DesktopSyncApi;
    const service = createDashboardLiveService(createApi(twoProjectSnapshot), syncApi);

    await service.perform({ type: "syncAll" });

    expect(order).toEqual(["project-1", "project-2"]);
    expect(maximumActive).toBe(1);
    expect(syncApi.perform.mock.calls.map(([command]) => command)).toEqual([
      { type: "requestSync", projectKey: "project-1" },
      { type: "requestSync", projectKey: "project-2" },
    ]);
  });

  it.each([
    { type: "addProject" },
    { type: "openSettings" },
    { type: "openProject", projectKey: "project-1" },
    { type: "viewProgress", projectKey: "project-1" },
  ] satisfies DashboardIntent[])("does not invoke the desktop API for $type", async (intent) => {
    const api = createApi();
    const syncApi = createSyncApi();
    const service = createDashboardLiveService(api, syncApi);

    await service.perform(intent);

    expect(api.perform).not.toHaveBeenCalled();
    expect(syncApi.perform).not.toHaveBeenCalled();
  });
});

 it("routes cancelRun and emits the refreshed canceling snapshot", async () => {
   const api = createApi();
   const canceling: DocNestDesktopSyncSnapshot = {
     ...idleSyncSnapshot,
     activity: "canceling",
     activeMode: "full",
   };
   const syncApi = createSyncApi(canceling);
   const service = createDashboardLiveService(api, syncApi);
   const listener = vi.fn();
   service.subscribe(listener);

   await service.perform({ type: "cancelRun", projectKey: "project-1" });

   expect(syncApi.perform).toHaveBeenCalledWith({ type: "cancelProject", projectKey: "project-1" });
   expect(api.perform).not.toHaveBeenCalled();
   expect(api.getSnapshot).toHaveBeenCalledOnce();
   expect(syncApi.getSnapshot).toHaveBeenCalledWith("project-1");
   expect(listener).toHaveBeenCalledOnce();
   expect(listener.mock.calls[0][0].snapshot.projects[0]).toMatchObject({
     activity: "canceling",
     activeMode: "full", cancelable: false,
     progress: { kind: "indeterminate", stage: "Canceling…" },
   });
 });

 it("routes retryProject and emits syncing before awaiting completion", async () => {
   const api = createApi();
   let resolvePerform!: (snapshot: DocNestDesktopSyncSnapshot) => void;
   const syncApi = {
     getSnapshot: vi.fn().mockResolvedValue(idleSyncSnapshot),
     perform: vi.fn(() => new Promise<DocNestDesktopSyncSnapshot>((resolve) => { resolvePerform = resolve; })),
   } satisfies DesktopSyncApi;
   const service = createDashboardLiveService(api, syncApi);
   await service.getSnapshot();
   const listener = vi.fn();
   service.subscribe(listener);

   const pending = service.perform({ type: "retryProject", projectKey: "project-1" });
   await service.perform({ type: "retryProject", projectKey: "project-1" });
   expect(syncApi.perform).toHaveBeenCalledOnce();

   expect(syncApi.perform).toHaveBeenCalledWith({ type: "retryProject", projectKey: "project-1" });
   expect(listener.mock.calls[0][0].snapshot.projects[0]).toMatchObject({
     activity: "syncing",
     cancelable: true,
     progress: { kind: "indeterminate", stage: "Synchronizing…" },
   });
   resolvePerform(idleSyncSnapshot);
   await pending;
   expect(listener.mock.calls[1][0].snapshot.projects[0]).toMatchObject({ activity: "idle", activeMode: null, cancelable: false });
   expect(api.getSnapshot).toHaveBeenCalledTimes(2);
   expect(syncApi.getSnapshot).toHaveBeenCalledTimes(2);
   expect(api.perform).not.toHaveBeenCalled();
 });

 it("refreshes active page progress only while subscribed", async () => {
   vi.useFakeTimers();
   try {
     const api = createApi();
     const syncApi = createSyncApi({ ...idleSyncSnapshot, activity: "syncing", activeMode: "full",
       progress: { completed: 17, total: 42, stage: "Synchronizing pages…" } });
     const service = createDashboardLiveService(api, syncApi);
     const listener = vi.fn();
     const unsubscribe = service.subscribe(listener);
     await service.getSnapshot();
     await vi.advanceTimersByTimeAsync(1000);
     expect(listener.mock.calls.at(-1)![0].snapshot.projects[0].progress).toMatchObject({ kind: "determinate", completed: 17, total: 42 });
     unsubscribe();
     expect(vi.getTimerCount()).toBe(0);
     const count = syncApi.getSnapshot.mock.calls.length;
     await vi.advanceTimersByTimeAsync(2000);
     expect(syncApi.getSnapshot).toHaveBeenCalledTimes(count);
   } finally { vi.useRealTimers(); }
 });

it.each(["syncProject", "retryProject", "syncAll"] as const)("allows %s while globally paused without changing settings", async type => {
  const api = createApi({ ...desktopSnapshot, background: "paused" });
  const syncApi = createSyncApi();
  const service = createDashboardLiveService(api, syncApi);
  await service.perform(type === "syncAll" ? { type } : { type, projectKey: "project-1" });
  expect(syncApi.perform).toHaveBeenCalledExactlyOnceWith({ type: type === "retryProject" ? "retryProject" : "requestSync", projectKey: "project-1" });
  expect(api.perform).not.toHaveBeenCalled();
  expect((await service.getSnapshot()).background).toBe("paused");
});

it("Sync All skips project pause, active runs and offline/storage restrictions during global pause", async () => {
  const projects = ["ready", "paused", "active"].map(projectKey => ({ ...desktopSnapshot.projects[0], projectKey, paused: projectKey === "paused" }));
  const api = createApi({ ...desktopSnapshot, background: "paused", projects });
  const syncApi = createSyncApi();
  syncApi.getSnapshot.mockImplementation(async projectKey => ({ ...idleSyncSnapshot, projectKey,
    activity: projectKey === "active" ? "syncing" : "idle" }));
  const service = createDashboardLiveService(api, syncApi);
  await service.perform({ type: "syncAll" });
  expect(syncApi.perform).toHaveBeenCalledExactlyOnceWith({ type: "requestSync", projectKey: "ready" });
  for (const overrides of [{ connection: "disconnected" }, { storage: "unavailable" }] as const) {
    const blocked = createDashboardLiveService(createApi({ ...desktopSnapshot, background: "paused", ...overrides }), syncApi);
    syncApi.perform.mockClear();
    await blocked.perform({ type: "syncAll" });
    expect(syncApi.perform).not.toHaveBeenCalled();
  }
});


it("Sync All leaves existing first-sync jobs alone when every configured project is active", async () => {
  const api = createApi({ ...desktopSnapshot, background: "paused" });
  const syncApi = createSyncApi({ ...idleSyncSnapshot, activity: "syncing", activeMode: "full" });
  const service = createDashboardLiveService(api, syncApi);
  await service.perform({ type: "syncAll" });
  expect(syncApi.perform).not.toHaveBeenCalled();
  expect(api.perform).not.toHaveBeenCalled();
  expect((await service.getSnapshot()).projects[0]).toMatchObject({ activity: "syncing" });
});
