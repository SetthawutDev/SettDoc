/*
 * Purpose: Checks settings.live behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { describe, expect, it, vi } from "vitest";
import {
  createSettingsLiveService,
  mapDesktopSettingsSnapshot,
  type DesktopSettingsApi,
} from "./settings.live";
import type { SettingsIntent } from "./settings.types";

const desktopSnapshot: DocNestDesktopSettingsSnapshot = {
  mainFolderPath: "/Users/example/Documents/DocNest",
  storageAvailable: true,
  globallyPaused: false,
  startAtLogin: true,
  appVersion: "2.3.4",
  connectionStatus: "disconnected",
  workspaceName: null,
  connectionValidation: "idle",
};

function createDesktopApi(snapshot = desktopSnapshot) {
  return {
    getSnapshot: vi.fn(async () => snapshot),
    perform: vi.fn(async () => snapshot),
  } satisfies DesktopSettingsApi;
}

describe("live Settings service", () => {
  it("maps a disconnected desktop snapshot", () => {
    expect(mapDesktopSettingsSnapshot(desktopSnapshot)).toEqual({
      connection: {
        status: "disconnected",
        validation: "idle",
        hasInaccessibleProjects: false,
      },
      storage: {
        status: "available",
        mainFolderPath: "/Users/example/Documents/DocNest",
      },
      background: {
        status: "running",
        startAtLogin: true,
      },
      updates: {
        status: "notChecked",
        currentVersion: "2.3.4",
      },
    });
  });

  it("maps a connected desktop snapshot and workspace name", () => {
    expect(mapDesktopSettingsSnapshot({
      ...desktopSnapshot,
      connectionStatus: "connected",
      workspaceName: "Example Workspace",
    }).connection).toEqual({
      status: "connected",
      validation: "idle",
      hasInaccessibleProjects: false,
      workspaceName: "Example Workspace",
    });
  });

  it("maps desktop connection validation", () => {
    expect(mapDesktopSettingsSnapshot({
      ...desktopSnapshot,
      connectionValidation: "invalidReplacement",
    }).connection).toEqual({
      status: "disconnected",
      validation: "invalidReplacement",
      hasInaccessibleProjects: false,
    });
  });

  it("keeps storage and background snapshot mappings", () => {
    expect(mapDesktopSettingsSnapshot({
      ...desktopSnapshot,
      mainFolderPath: null,
      storageAvailable: false,
      globallyPaused: true,
    })).toMatchObject({
      storage: { status: "unavailable", mainFolderPath: "Not configured" },
      background: { status: "paused", startAtLogin: true },
    });
  });

  it.each<{
    intent: SettingsIntent;
    command: DocNestDesktopSettingsCommand;
  }>([
    {
      intent: { type: "copyStoragePath" },
      command: { type: "copyMainFolderPath" },
    },
    {
      intent: { type: "changeStorageLocation" },
      command: { type: "chooseMainFolder" },
    },
    {
      intent: { type: "setStartAtLogin", enabled: false },
      command: { type: "setStartAtLogin", enabled: false },
    },
    {
      intent: { type: "pauseAll" },
      command: { type: "setGlobalPause", paused: true },
    },
    {
      intent: { type: "resumeAll" },
      command: { type: "setGlobalPause", paused: false },
    },
    {
      intent: { type: "validateToken", token: "replacement-token" },
      command: { type: "validateNotionToken", token: "replacement-token" },
    },
  ])("maps $intent.type to its desktop command", async ({ intent, command }) => {
    const api = createDesktopApi();
    const service = createSettingsLiveService(api);

    await service.perform(intent);

    expect(api.perform).toHaveBeenCalledOnce();
    expect(api.perform).toHaveBeenCalledWith(command);
  });

  it("updates its cached snapshot and emits snapshotChanged after perform", async () => {
    const updatedDesktopSnapshot = {
      ...desktopSnapshot,
      globallyPaused: true,
    };
    const api = createDesktopApi(updatedDesktopSnapshot);
    const service = createSettingsLiveService(api);
    const listener = vi.fn();
    service.subscribe(listener);

    await service.perform({ type: "pauseAll" });

    const expectedSnapshot = mapDesktopSettingsSnapshot(updatedDesktopSnapshot);
    expect(listener).toHaveBeenCalledWith({
      type: "snapshotChanged",
      snapshot: expectedSnapshot,
    });
    expect(await service.getSnapshot()).toEqual(expectedSnapshot);
    expect(api.getSnapshot).not.toHaveBeenCalled();
  });

  it("emits validating before a valid final connection state", async () => {
    const connectedSnapshot: DocNestDesktopSettingsSnapshot = {
      ...desktopSnapshot,
      connectionStatus: "connected",
      workspaceName: "Example Workspace",
    };
    let resolvePerform!: (snapshot: DocNestDesktopSettingsSnapshot) => void;
    const api = {
      getSnapshot: vi.fn(async () => desktopSnapshot),
      perform: vi.fn(() => new Promise<DocNestDesktopSettingsSnapshot>((resolve) => {
        resolvePerform = resolve;
      })),
    } satisfies DesktopSettingsApi;
    const service = createSettingsLiveService(api);
    const listener = vi.fn();
    service.subscribe(listener);

    const pending = service.perform({ type: "validateToken", token: "valid-token" });
    await Promise.resolve();

    expect(api.getSnapshot).toHaveBeenCalledOnce();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0][0].snapshot.connection).toEqual({
      status: "validating",
      validation: "idle",
      hasInaccessibleProjects: false,
    });

    resolvePerform(connectedSnapshot);
    await pending;

    expect(listener.mock.calls[1][0].snapshot.connection).toEqual({
      status: "connected",
      validation: "idle",
      hasInaccessibleProjects: false,
      workspaceName: "Example Workspace",
    });
    expect(await service.getSnapshot()).toEqual(mapDesktopSettingsSnapshot(connectedSnapshot));
  });

  it("maps an invalid result while disconnected", async () => {
    const invalidSnapshot: DocNestDesktopSettingsSnapshot = {
      ...desktopSnapshot,
      connectionValidation: "invalidReplacement",
    };
    const api = {
      getSnapshot: vi.fn(async () => desktopSnapshot),
      perform: vi.fn(async () => invalidSnapshot),
    } satisfies DesktopSettingsApi;
    const service = createSettingsLiveService(api);
    const listener = vi.fn();
    service.subscribe(listener);

    await service.perform({ type: "validateToken", token: "invalid-token" });

    expect(listener.mock.calls[1][0].snapshot.connection).toEqual({
      status: "disconnected",
      validation: "invalidReplacement",
      hasInaccessibleProjects: false,
    });
  });

  it("keeps an existing connection after an invalid replacement", async () => {
    const connectedSnapshot: DocNestDesktopSettingsSnapshot = {
      ...desktopSnapshot,
      connectionStatus: "connected",
      workspaceName: "Existing Workspace",
    };
    const invalidReplacementSnapshot: DocNestDesktopSettingsSnapshot = {
      ...connectedSnapshot,
      connectionValidation: "invalidReplacement",
    };
    const api = {
      getSnapshot: vi.fn(async () => connectedSnapshot),
      perform: vi.fn(async () => invalidReplacementSnapshot),
    } satisfies DesktopSettingsApi;
    const service = createSettingsLiveService(api);
    const listener = vi.fn();
    service.subscribe(listener);

    await service.perform({ type: "validateToken", token: "invalid-replacement" });

    expect(listener.mock.calls[0][0].snapshot.connection).toEqual({
      status: "validating",
      validation: "idle",
      hasInaccessibleProjects: false,
      workspaceName: "Existing Workspace",
    });
    expect(listener.mock.calls[1][0].snapshot.connection).toEqual({
      status: "connected",
      validation: "invalidReplacement",
      hasInaccessibleProjects: false,
      workspaceName: "Existing Workspace",
    });
  });

  it("opens release notes through the desktop boundary", async () => {
    const api = createDesktopApi();
    const service = createSettingsLiveService(api);

    await service.perform({ type: "reviewUpdate" });

    expect(api.getSnapshot).not.toHaveBeenCalled();
    expect(api.perform).toHaveBeenCalledWith({ type: "openReleaseNotes" });
  });
});


it("reloads authoritative settings after leaving Settings and changing pause from the navbar", async () => {
  let current = { ...desktopSnapshot, globallyPaused: false };
  const api = { getSnapshot: vi.fn(async () => current), perform: vi.fn(async () => current) };
  const service = createSettingsLiveService(api);
  const leave = service.subscribe(vi.fn());
  expect((await service.getSnapshot()).background.status).toBe("running");
  leave();
  current = { ...current, globallyPaused: true };
  const leaveAgain = service.subscribe(vi.fn());
  expect((await service.getSnapshot()).background.status).toBe("paused");
  leaveAgain();
  current = { ...current, globallyPaused: false };
  expect((await service.getSnapshot()).background.status).toBe("running");
  expect(api.getSnapshot).toHaveBeenCalledTimes(3);
});
