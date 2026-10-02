import { describe, expect, it, vi } from "vitest";
import {
  createProjectDetailsLiveService,
  mapDesktopProjectDetailsSnapshot,
  type DesktopProjectDetailsApi,
} from "./project-details.live";
import type { ProjectDetailsIntent } from "./project-details.types";

const desktopSnapshot: DocNestDesktopProjectDetailsSnapshot = {
  projectKey: "project-1",
  title: "Project One",
  notionRootUrl: "https://www.notion.so/project-1",
  localPath: null,
  paused: false,
  connection: "connected",
  background: "running",
  storage: "available",
};

function createApi(
  snapshot: DocNestDesktopProjectDetailsSnapshot = desktopSnapshot,
) {
  return {
    getSnapshot: vi.fn(async (_projectKey: string) => snapshot),
    perform: vi.fn(
      async (
        _projectKey: string,
        _command: DocNestDesktopProjectDetailsCommand,
      ) => snapshot,
    ),
  } satisfies DesktopProjectDetailsApi;
}

describe("mapDesktopProjectDetailsSnapshot", () => {
  it("maps a desktop snapshot without run or progress data", () => {
    expect(mapDesktopProjectDetailsSnapshot(desktopSnapshot)).toEqual({
      projectKey: "project-1",
      title: "Project One",
      notionRootUrl: "https://www.notion.so/project-1",
      localPath: "Not configured",
      activity: "idle",
      condition: "normal",
      tree: [],
    });
  });

  it.each([
    [
      {
        storage: "unavailable",
        connection: "disconnected",
        background: "paused",
        paused: true,
      },
      "storageUnavailable",
    ],
    [
      { connection: "disconnected", background: "paused", paused: true },
      "offline",
    ],
    [{ background: "paused", paused: true }, "pausedGlobally"],
    [{ paused: true }, "pausedProject"],
    [{}, "normal"],
  ] as const)("applies condition precedence for %o", (overrides, condition) => {
    expect(
      mapDesktopProjectDetailsSnapshot({
        ...desktopSnapshot,
        ...overrides,
      }).condition,
    ).toBe(condition);
  });

  it("always maps an empty tree", () => {
    expect(mapDesktopProjectDetailsSnapshot(desktopSnapshot).tree).toEqual([]);
  });
});

describe("createProjectDetailsLiveService", () => {
  it.each([
    [{ type: "copyPath" }, { type: "copyProjectPath" }],
    [{ type: "openFolder" }, { type: "openProjectFolder" }],
    [
      { type: "pauseProject" },
      { type: "setProjectPause", paused: true },
    ],
    [
      { type: "resumeProject" },
      { type: "setProjectPause", paused: false },
    ],
  ] as const)("maps the %s intent", async (intent, command) => {
    const api = createApi();
    const service = createProjectDetailsLiveService("project-1", api);

    await service.perform(intent);

    expect(api.perform).toHaveBeenCalledWith("project-1", command);
  });

  it("emits snapshotChanged after a supported perform", async () => {
    const updatedSnapshot = {
      ...desktopSnapshot,
      title: "Updated Project",
      paused: true,
    };
    const api = createApi(updatedSnapshot);
    const service = createProjectDetailsLiveService("project-1", api);
    const listener = vi.fn();
    service.subscribe(listener);

    await service.perform({ type: "pauseProject" });

    expect(listener).toHaveBeenCalledWith({
      type: "snapshotChanged",
      snapshot: mapDesktopProjectDetailsSnapshot(updatedSnapshot),
    });
  });

  it.each([
    "revealFile",
    "syncProject",
    "viewProgress",
    "cancelRun",
    "retryProject",
    "reviewConflict",
    "removeProject",
  ] as const)("does not invoke the desktop API for %s", async (type) => {
    const api = createApi();
    const service = createProjectDetailsLiveService("project-1", api);

    await service.perform({ type } as ProjectDetailsIntent);

    expect(api.perform).not.toHaveBeenCalled();
  });

  it("passes the project key to getSnapshot and perform", async () => {
    const api = createApi();
    const service = createProjectDetailsLiveService("selected-project", api);

    await service.getSnapshot();
    await service.perform({ type: "copyPath" });

    expect(api.getSnapshot).toHaveBeenCalledWith("selected-project");
    expect(api.perform).toHaveBeenCalledWith("selected-project", {
      type: "copyProjectPath",
    });
  });
});
