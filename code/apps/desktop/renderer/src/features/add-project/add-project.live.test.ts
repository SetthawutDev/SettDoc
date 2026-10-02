import { describe, expect, it, vi } from "vitest";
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

describe("Add Project live service", () => {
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

  it("maps overlap with the configured project", () => {
    const failure = { kind: "overlap", existingProjectTitle: "Existing", existingProjectKey: "key" } as const;
    expect(mapDesktopAddProjectSnapshot({ ...desktopSnapshot, phase: "validationFailure", notionRootUrl: "entered", failure }).failure).toEqual(failure);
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
