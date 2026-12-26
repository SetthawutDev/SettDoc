/*
 * Purpose: Checks add project.live behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createAddProjectLiveService,
  mapDesktopAddProjectSnapshot,
  type DesktopAddProjectApi,
} from "./add-project.live";

const desktopSnapshot: DocNestDesktopAddProjectSnapshot = {
  phase: "default",
  notionRootUrl: "",
  connection: "connected",
  destination: {
    status: "available",
    path: "/Users/example/Documents/DocNest",
  },
  failure: null,
  resolved: null,
};

function createApi(snapshot = desktopSnapshot) {
  return {
    getSnapshot: vi.fn().mockResolvedValue(snapshot),
    perform: vi.fn().mockResolvedValue(snapshot),
  } satisfies DesktopAddProjectApi;
}

afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

const scanSnapshot: DocNestDesktopAddProjectSnapshot = {
  ...desktopSnapshot, notionRootUrl: "https://www.notion.so/project",
  validationProgress: { stage: "root", waitingUntil: null },
};

const finalSnapshot: DocNestDesktopAddProjectSnapshot = {
  ...scanSnapshot, phase: "validated", validationProgress: null,
  resolved: { pageTitle: "Project", mirrorFolderName: "project" },
};

describe("Add Project live service", () => {
  it.each(["validateRoot", "addProject"] as const)("polls live %s progress and stops at completion", async type => {
    vi.useFakeTimers();
    const api = createApi();
    let finish!: (snapshot: DocNestDesktopAddProjectSnapshot) => void;
    api.perform.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const service = createAddProjectLiveService(api);
    await service.getSnapshot();
    const listener = vi.fn();
    service.subscribe(listener);
    const intent = type === "validateRoot" ? { type, notionRootUrl: scanSnapshot.notionRootUrl } as const
      : { type, notionRootUrl: scanSnapshot.notionRootUrl, firstSync: "syncLater" } as const;
    const pending = service.perform(intent);
    api.getSnapshot.mockResolvedValue(scanSnapshot);
    await vi.advanceTimersByTimeAsync(500);
    expect(listener.mock.lastCall?.[0].snapshot).toMatchObject({ phase: "validating", validationProgress: scanSnapshot.validationProgress });
    finish(finalSnapshot);
    await pending;
    expect(listener.mock.lastCall?.[0].snapshot).toMatchObject({ phase: "validated" });
    expect(listener.mock.lastCall?.[0].snapshot.validationProgress).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("discards a stale progress poll that resolves after completion", async () => {
    vi.useFakeTimers();
    const api = createApi();
    let finish!: (snapshot: DocNestDesktopAddProjectSnapshot) => void;
    let finishPoll!: (snapshot: DocNestDesktopAddProjectSnapshot) => void;
    api.perform.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const service = createAddProjectLiveService(api);
    await service.getSnapshot();
    const listener = vi.fn();
    service.subscribe(listener);
    const pending = service.perform({ type: "validateRoot", notionRootUrl: scanSnapshot.notionRootUrl });
    api.getSnapshot.mockImplementationOnce(() => new Promise(resolve => { finishPoll = resolve; }));
    await vi.advanceTimersByTimeAsync(500);
    finish(finalSnapshot);
    await pending;
    finishPoll(scanSnapshot);
    await vi.advanceTimersByTimeAsync(1000);
    expect(listener.mock.lastCall?.[0].snapshot.phase).toBe("validated");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops polling when the popup closes and resumes when reopened", async () => {
    vi.useFakeTimers();
    const api = createApi();
    let finish!: (snapshot: DocNestDesktopAddProjectSnapshot) => void;
    api.perform.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const service = createAddProjectLiveService(api);
    await service.getSnapshot();
    const unsubscribe = service.subscribe(vi.fn());
    const pending = service.perform({ type: "validateRoot", notionRootUrl: scanSnapshot.notionRootUrl });
    unsubscribe();
    await vi.advanceTimersByTimeAsync(1500);
    expect(api.getSnapshot).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    const listener = vi.fn();
    service.subscribe(listener);
    api.getSnapshot.mockResolvedValue(scanSnapshot);
    await vi.advanceTimersByTimeAsync(500);
    expect(listener.mock.lastCall?.[0].snapshot.validationProgress.stage).toBe("root");
    finish(finalSnapshot);
    await pending;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("missed progress polls do not fail validation and rejection stops polling", async () => {
    vi.useFakeTimers();
    const api = createApi();
    let reject!: (error: Error) => void;
    api.perform.mockImplementation(() => new Promise((_resolve, fail) => { reject = fail; }));
    const service = createAddProjectLiveService(api);
    await service.getSnapshot();
    service.subscribe(vi.fn());
    const pending = service.perform({ type: "validateRoot", notionRootUrl: scanSnapshot.notionRootUrl });
    api.getSnapshot.mockRejectedValueOnce(new Error("progress unavailable"));
    await vi.advanceTimersByTimeAsync(500);
    const rejected = expect(pending).rejects.toThrow("validation unavailable");
    reject(new Error("validation unavailable"));
    await rejected;
    expect(vi.getTimerCount()).toBe(0);
  });
  it("ignores invalid progress and sanitizes cooldown values", () => {
    expect(mapDesktopAddProjectSnapshot({ ...desktopSnapshot,
      validationProgress: { stage: "hierarchy" } as unknown as DocNestDesktopValidationProgress,
    })).toMatchObject({ phase: "default" });
    expect(mapDesktopAddProjectSnapshot({ ...desktopSnapshot,
      validationProgress: { stage: "root", waitingUntil: Infinity },
    }).validationProgress).toEqual({ stage: "root", waitingUntil: null });
  });

  it("clears a stale validating state after an IPC error and permits retry", async () => {
    const api = createApi(scanSnapshot);
    api.perform.mockRejectedValueOnce(new Error("failed"));
    const service = createAddProjectLiveService(api);
    const listener = vi.fn();
    service.subscribe(listener);
    await service.getSnapshot();
    await expect(service.perform({ type: "validateRoot", notionRootUrl: scanSnapshot.notionRootUrl })).rejects.toThrow("failed");
    expect(listener.mock.lastCall?.[0].snapshot).toMatchObject({ phase: "validationFailure", validationProgress: undefined });
    api.perform.mockResolvedValueOnce(finalSnapshot);
    await service.perform({ type: "validateRoot", notionRootUrl: scanSnapshot.notionRootUrl });
    expect(listener.mock.lastCall?.[0].snapshot.phase).toBe("validated");
  });

  it("clears validation after a first-operation failure when recovery polling also fails", async () => {
    const api = createApi();
    api.getSnapshot.mockResolvedValueOnce(desktopSnapshot).mockRejectedValue(new Error("offline"));
    api.perform.mockRejectedValue(new Error("validation failed"));
    const service = createAddProjectLiveService(api);
    const listener = vi.fn();
    service.subscribe(listener);
    await expect(service.perform({ type: "validateRoot", notionRootUrl: "entered" })).rejects.toThrow("validation failed");
    expect(listener.mock.lastCall?.[0].snapshot).toMatchObject({ phase: "validationFailure", validationProgress: undefined });
  });

  it("maps a default desktop snapshot", () => {
    expect(mapDesktopAddProjectSnapshot(desktopSnapshot)).toEqual({
      phase: "default",
      notionRootUrl: "",
      connection: "connected",
      destination: {
        status: "available",
        path: "/Users/example/Documents/DocNest",
      },
      failure: undefined,
      resolved: undefined,
    });
  });

  it("omits a null destination path", () => {
    const mapped = mapDesktopAddProjectSnapshot({
      ...desktopSnapshot,
      destination: { status: "missing", path: null },
    });

    expect(mapped.destination).toEqual({ status: "missing" });
    expect(mapped.destination).not.toHaveProperty("path");
  });

  it("maps a validated desktop snapshot", () => {
    expect(mapDesktopAddProjectSnapshot({
      ...desktopSnapshot,
      phase: "validated",
      notionRootUrl: "https://www.notion.so/Project-0123456789abcdef0123456789abcdef",
      resolved: {
        pageTitle: "Project",
        mirrorFolderName: "project",
      },
    })).toMatchObject({
      phase: "validated",
      notionRootUrl: "https://www.notion.so/Project-0123456789abcdef0123456789abcdef",
      resolved: {
        pageTitle: "Project",
        mirrorFolderName: "project",
      },
    });
  });

  it("maps an unavailable root failure", () => {
    expect(mapDesktopAddProjectSnapshot({
      ...desktopSnapshot,
      phase: "validationFailure",
      failure: { kind: "unavailableRoot" },
    }).failure).toEqual({ kind: "unavailableRoot" });
  });

  it("maps a duplicate failure", () => {
    expect(mapDesktopAddProjectSnapshot({
      ...desktopSnapshot,
      phase: "validationFailure",
      failure: {
        kind: "duplicate",
        existingProjectTitle: "Existing Project",
        existingProjectKey: "existing-project-id",
      },
    }).failure).toEqual({
      kind: "duplicate",
      existingProjectTitle: "Existing Project",
      existingProjectKey: "existing-project-id",
    });
  });

  it("emits validating before the final snapshot and maps validateRoot", async () => {
    const notionRootUrl = "https://www.notion.so/Project-0123456789abcdef0123456789abcdef";
    const validatedDesktopSnapshot: DocNestDesktopAddProjectSnapshot = {
      ...desktopSnapshot,
      phase: "validated",
      notionRootUrl,
      resolved: { pageTitle: "Project", mirrorFolderName: "project" },
    };
    let resolvePerform!: (snapshot: DocNestDesktopAddProjectSnapshot) => void;
    const api = {
      getSnapshot: vi.fn().mockResolvedValue(desktopSnapshot),
      perform: vi.fn(() => new Promise<DocNestDesktopAddProjectSnapshot>((resolve) => {
        resolvePerform = resolve;
      })),
    } satisfies DesktopAddProjectApi;
    const service = createAddProjectLiveService(api);
    const listener = vi.fn();
    await service.getSnapshot();
    service.subscribe(listener);

    const pending = service.perform({ type: "validateRoot", notionRootUrl });

    expect(api.perform).toHaveBeenCalledWith({ type: "validateRoot", notionRootUrl });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0][0].snapshot).toMatchObject({
      phase: "validating",
      notionRootUrl,
      failure: undefined,
      resolved: undefined,
    });

    resolvePerform(validatedDesktopSnapshot);
    await pending;

    expect(listener.mock.calls[1][0].snapshot).toEqual(
      mapDesktopAddProjectSnapshot(validatedDesktopSnapshot),
    );
  });

  it("maps chooseDestination and emits the final snapshot", async () => {
    const selectedDesktopSnapshot: DocNestDesktopAddProjectSnapshot = {
      ...desktopSnapshot,
      destination: { status: "available", path: "/Volumes/Projects" },
    };
    const api = createApi(selectedDesktopSnapshot);
    const service = createAddProjectLiveService(api);
    const listener = vi.fn();
    service.subscribe(listener);

    await service.perform({ type: "chooseDestination" });

    expect(api.perform).toHaveBeenCalledWith({ type: "chooseDestination" });
    expect(listener).toHaveBeenCalledWith({
      type: "snapshotChanged",
      snapshot: mapDesktopAddProjectSnapshot(selectedDesktopSnapshot),
    });
  });

  it("passes firstSync through registration", async () => {
    const api = createApi();
    const service = createAddProjectLiveService(api);
    const notionRootUrl = "https://www.notion.so/Project-0123456789abcdef0123456789abcdef";

    await service.perform({
      type: "addProject",
      notionRootUrl,
      firstSync: "syncNow",
    });

    expect(api.perform).toHaveBeenCalledWith({
      type: "registerValidatedProject",
      notionRootUrl,
      firstSync: "syncNow",
    });
    expect(api.perform.mock.calls[0][0]).toHaveProperty("firstSync", "syncNow");
  });

  it.each(["validateRoot", "addProject"] as const)("guards repeated %s while pending", async (type) => {
    let finish!: (snapshot: DocNestDesktopAddProjectSnapshot) => void;
    const api = createApi();
    api.perform.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const service = createAddProjectLiveService(api);
    await service.getSnapshot();
    const intent = type === "validateRoot"
      ? { type, notionRootUrl: "entered" } as const
      : { type, notionRootUrl: "entered", firstSync: "syncNow" } as const;
    const pending = service.perform(intent);
    await service.perform(intent);
    expect(api.perform).toHaveBeenCalledOnce();
    finish(desktopSnapshot);
    await pending;
  });

  it.each([
    { type: "openExistingProject", projectKey: "existing-project-id" } as const,
    { type: "openSettings" } as const,
  ])("keeps $type as a no-op", async (intent) => {
    const api = createApi();
    const service = createAddProjectLiveService(api);

    await service.perform(intent);

    expect(api.getSnapshot).not.toHaveBeenCalled();
    expect(api.perform).not.toHaveBeenCalled();
  });
});
