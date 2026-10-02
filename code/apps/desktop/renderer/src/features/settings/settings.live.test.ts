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
};

function createDesktopApi(snapshot = desktopSnapshot) {
  return {
    getSnapshot: vi.fn(async () => snapshot),
    perform: vi.fn(async () => snapshot),
  } satisfies DesktopSettingsApi;
}

describe("live Settings service", () => {
  it("maps a desktop snapshot to the renderer Settings snapshot", () => {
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
        status: "upToDate",
        currentVersion: "2.3.4",
      },
    });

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

  it.each<SettingsIntent>([
    { type: "validateToken", token: "replacement-token" },
    { type: "reviewUpdate" },
  ])("does not invoke the desktop API for $type", async (intent) => {
    const api = createDesktopApi();
    const service = createSettingsLiveService(api);

    await service.perform(intent);

    expect(api.getSnapshot).not.toHaveBeenCalled();
    expect(api.perform).not.toHaveBeenCalled();
  });
});
