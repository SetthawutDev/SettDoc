/*
 * Purpose: Checks project details.live behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { describe, expect, it, vi } from "vitest";
import {
  createProjectDetailsLiveService,
  mapDesktopProjectDetailsSnapshot,
  type DesktopProjectDetailsApi,
} from "./project-details.live";
import type { ProjectDetailsIntent } from "./project-details.types";
import type { DesktopSyncApi } from "../projects";

const desktopSnapshot: DocNestDesktopProjectDetailsSnapshot = {
  tree: [],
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

  it("maps the desktop Markdown tree", () => {
    const tree: DocNestDesktopProjectDetailsTreeNode[] = [{
      key: "product",
      name: "product",
      kind: "folder",
      children: [{ key: "product/index.md", name: "index.md", kind: "markdown" }],
    }];
    expect(mapDesktopProjectDetailsSnapshot({ ...desktopSnapshot, tree }).tree).toEqual(tree);
  });
});

describe("createProjectDetailsLiveService", () => {
  it.each([
    [{ type: "copyPath" }, { type: "copyProjectPath" }],
    [{ type: "openFolder" }, { type: "openProjectFolder" }],
    [
      { type: "revealFile", nodeKey: "product/index.md" },
      { type: "revealProjectFile", nodeKey: "product/index.md" },
    ],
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
    const service = createProjectDetailsLiveService("project-1", api, createSyncApi());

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
    const service = createProjectDetailsLiveService("project-1", api, createSyncApi());
    const listener = vi.fn();
    service.subscribe(listener);

    await service.perform({ type: "pauseProject" });

    expect(listener).toHaveBeenCalledWith({
      type: "snapshotChanged",
      snapshot: { ...mapDesktopProjectDetailsSnapshot(updatedSnapshot), activeMode: null, cancelable: false },
    });
  });

  it("merges project sync state", async () => {
    const syncApi = createSyncApi({
      projectKey: "project-1",
      activity: "syncing",
      activeMode: "full",
      progress: { completed: 17, total: 42, stage: "Synchronizing pages…" },
      latestRun: {
        outcome: "failed",
        completedAt: "2026-10-02T12:00:00.000Z",
        counts: { successful: 1, skipped: 2, failed: 3 },

        retryAvailable: true,
      },
    });
    const service = createProjectDetailsLiveService("project-1", createApi({ ...desktopSnapshot, hasUnresolvedConflict: true }), syncApi);

    expect(await service.getSnapshot()).toMatchObject({
      activity: "syncing",
      condition: "normal",
      latestRun: {
        outcome: "failed",
        when: "2026-10-02T12:00:00.000Z",
        counts: { successful: 1, skipped: 2, failed: 3 },
      },
      progress: { kind: "determinate", completed: 17, total: 42, stage: "Synchronizing pages…" },
      tree: [],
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
    const service = createProjectDetailsLiveService("project-1", createApi(), syncApi);
    const listener = vi.fn();
    await service.getSnapshot();
    service.subscribe(listener);

    const pending = service.perform({
      type: "syncProject",

    });

    expect(syncApi.perform).toHaveBeenCalledWith({
      type: "requestSync",
      projectKey: "project-1",

    });
    expect(listener.mock.calls[0][0].snapshot).toMatchObject({
      activity: "syncing",
      progress: { kind: "indeterminate", stage: "Synchronizing…" },
    });

    resolvePerform(finalSyncSnapshot);
    await pending;

    expect(listener.mock.calls[1][0].snapshot).toMatchObject({
      activity: "idle",
      activeMode: null, cancelable: false,
      latestRun: { outcome: "success" },
    });
  });

  it.each([
    "viewProgress",
    "removeProject",
  ] as const)("does not invoke the desktop API for %s", async (type) => {
    const api = createApi();
    const syncApi = createSyncApi();
    const service = createProjectDetailsLiveService("project-1", api, syncApi);

    await service.perform({ type } as ProjectDetailsIntent);

    expect(api.perform).not.toHaveBeenCalled();
    expect(syncApi.perform).not.toHaveBeenCalled();
  });

  it("passes the project key to getSnapshot and perform", async () => {
    const api = createApi();
    const syncApi = createSyncApi();
    const service = createProjectDetailsLiveService("selected-project", api, syncApi);

    await service.getSnapshot();
    await service.perform({ type: "copyPath" });

    expect(api.getSnapshot).toHaveBeenCalledWith("selected-project");
    expect(api.perform).toHaveBeenCalledWith("selected-project", {
      type: "copyProjectPath",
    });
    expect(syncApi.getSnapshot).toHaveBeenCalledWith("selected-project");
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
   const service = createProjectDetailsLiveService("project-1", api, syncApi);
   const listener = vi.fn();
   service.subscribe(listener);

   await service.perform({ type: "cancelRun" });

   expect(syncApi.perform).toHaveBeenCalledWith({ type: "cancelProject", projectKey: "project-1" });
   expect(api.perform).not.toHaveBeenCalled();
   expect(api.getSnapshot).toHaveBeenCalledOnce();
   expect(syncApi.getSnapshot).toHaveBeenCalledWith("project-1");
   expect(listener).toHaveBeenCalledOnce();
   expect(listener.mock.calls[0][0].snapshot).toMatchObject({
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
   const service = createProjectDetailsLiveService("project-1", api, syncApi);
   await service.getSnapshot();
   const listener = vi.fn();
   service.subscribe(listener);

   const pending = service.perform({ type: "retryProject" });
   await service.perform({ type: "retryProject" });
   expect(syncApi.perform).toHaveBeenCalledOnce();

   expect(syncApi.perform).toHaveBeenCalledWith({ type: "retryProject", projectKey: "project-1" });
   expect(listener.mock.calls[0][0].snapshot).toMatchObject({
     activity: "syncing",
     cancelable: true,
     progress: { kind: "indeterminate", stage: "Synchronizing…" },
   });
   resolvePerform(idleSyncSnapshot);
   await pending;
   expect(listener.mock.calls[1][0].snapshot).toMatchObject({ activity: "idle", activeMode: null, cancelable: false });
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
     const service = createProjectDetailsLiveService("project-1", api, syncApi);
     const listener = vi.fn();
     const unsubscribe = service.subscribe(listener);
     await service.getSnapshot();
     await vi.advanceTimersByTimeAsync(1000);
     expect(listener.mock.calls.at(-1)![0].snapshot.progress).toMatchObject({ kind: "determinate", completed: 17, total: 42 });
     unsubscribe();
     expect(vi.getTimerCount()).toBe(0);
     const count = syncApi.getSnapshot.mock.calls.length;
     await vi.advanceTimersByTimeAsync(2000);
     expect(syncApi.getSnapshot).toHaveBeenCalledTimes(count);
   } finally { vi.useRealTimers(); }
 });
