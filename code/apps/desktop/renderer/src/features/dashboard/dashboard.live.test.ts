import { describe, expect, it, vi } from "vitest";
import {
  createDashboardLiveService,
  mapDesktopDashboardSnapshot,
  type DesktopDashboardApi,
} from "./dashboard.live";
import type { DashboardIntent } from "./dashboard.types";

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
    const service = createDashboardLiveService(api);

    await service.perform(intent);

    expect(api.perform).toHaveBeenCalledWith(command);
  });

  it("emits snapshotChanged after a supported intent", async () => {
    const api = createApi();
    const service = createDashboardLiveService(api);
    const listener = vi.fn();
    service.subscribe(listener);

    await service.perform({ type: "copyPath", projectKey: "project-1" });

    expect(listener).toHaveBeenCalledWith({
      type: "snapshotChanged",
      snapshot: mapDesktopDashboardSnapshot(desktopSnapshot),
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
    const service = createDashboardLiveService(api);

    expect(await service.getSnapshot()).toEqual(mapDesktopDashboardSnapshot(desktopSnapshot));
    expect(await service.getSnapshot()).toEqual(
      mapDesktopDashboardSnapshot(refreshedDesktopSnapshot),
    );
    expect(api.getSnapshot).toHaveBeenCalledTimes(2);
  });

  it.each([
    { type: "addProject" },
    { type: "openSettings" },
    { type: "openProject", projectKey: "project-1" },
    { type: "syncAll", mode: "incremental" },
    { type: "syncProject", projectKey: "project-1", mode: "incremental" },
    { type: "viewProgress", projectKey: "project-1" },
    { type: "cancelRun", projectKey: "project-1" },
    { type: "retryProject", projectKey: "project-1" },
    { type: "reviewConflict", projectKey: "project-1" },
  ] satisfies DashboardIntent[])("does not invoke the desktop API for $type", async (intent) => {
    const api = createApi();
    const service = createDashboardLiveService(api);

    await service.perform(intent);

    expect(api.perform).not.toHaveBeenCalled();
  });
});
