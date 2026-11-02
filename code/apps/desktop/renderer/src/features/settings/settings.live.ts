import type {
  SettingsIntent,
  SettingsService,
  SettingsSnapshot,
} from "./settings.types";

export type DesktopSettingsApi = NonNullable<Window["docnest"]>["settings"];

export function mapDesktopSettingsSnapshot(
  snapshot: DocNestDesktopSettingsSnapshot,
): SettingsSnapshot {
  return {
    connection: {
      status: snapshot.connectionStatus,
      validation: snapshot.connectionValidation,
      hasInaccessibleProjects: false,
      ...(snapshot.workspaceName !== null
        ? { workspaceName: snapshot.workspaceName }
        : {}),
    },
    storage: {
      status: snapshot.storageAvailable ? "available" : "unavailable",
      mainFolderPath: snapshot.mainFolderPath ?? "Not configured",
    },
    background: {
      status: snapshot.globallyPaused ? "paused" : "running",
      startAtLogin: snapshot.startAtLogin,
    },
    updates: {
      status: "upToDate",
      currentVersion: snapshot.appVersion,
    },
  };
}

function mapIntent(intent: SettingsIntent): DocNestDesktopSettingsCommand | null {
  switch (intent.type) {
    case "copyStoragePath":
      return { type: "copyMainFolderPath" };
    case "changeStorageLocation":
      return { type: "chooseMainFolder" };
    case "setStartAtLogin":
      return { type: "setStartAtLogin", enabled: intent.enabled };
    case "pauseAll":
      return { type: "setGlobalPause", paused: true };
    case "resumeAll":
      return { type: "setGlobalPause", paused: false };
    case "validateToken":
      return { type: "validateNotionToken", token: intent.token };
    case "reviewUpdate":
      return null;
  }
}

export function createSettingsLiveService(api: DesktopSettingsApi): SettingsService {
  let cachedSnapshot: SettingsSnapshot | null = null;
  const listeners = new Set<Parameters<SettingsService["subscribe"]>[0]>();

  return {
    async getSnapshot() {
      if (cachedSnapshot !== null) return cachedSnapshot;
      cachedSnapshot = mapDesktopSettingsSnapshot(await api.getSnapshot());
      return cachedSnapshot;
    },

    async perform(intent) {
      const command = mapIntent(intent);
      if (command === null) return;

      const previous = cachedSnapshot;
      if (intent.type === "validateToken") {
        if (cachedSnapshot === null) {
          cachedSnapshot = mapDesktopSettingsSnapshot(await api.getSnapshot());
        }
        cachedSnapshot = {
          ...cachedSnapshot,
          connection: {
            ...cachedSnapshot.connection,
            status: "validating",
            validation: "idle",
          },
        };
        const event = { type: "snapshotChanged", snapshot: cachedSnapshot } as const;
        for (const listener of listeners) listener(event);
      }

      try {
        cachedSnapshot = mapDesktopSettingsSnapshot(await api.perform(command));
      } catch (error) {
        cachedSnapshot = await api.getSnapshot().then(mapDesktopSettingsSnapshot).catch(() => previous);
        if (cachedSnapshot) for (const listener of listeners) listener({ type: "snapshotChanged", snapshot: cachedSnapshot });
        throw error;
      }
      const event = { type: "snapshotChanged", snapshot: cachedSnapshot } as const;
      for (const listener of listeners) listener(event);
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        // Leaving Settings invalidates its view cache; the navbar can change global pause.
        if (listeners.size === 0) cachedSnapshot = null;
      };
    },
  };
}
