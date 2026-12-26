/*
 * Purpose: Adapts the approved desktop bridge into settings view state and user actions; privileged work stays behind IPC.
 * Used by:
 *   - apps/desktop/renderer/src/app/interaction-hardening.test.tsx
 *   - apps/desktop/renderer/src/app/navigation-loading.test.tsx
 *   - apps/desktop/renderer/src/app/routine-feedback.test.tsx
 *   - apps/desktop/renderer/src/app/ui-recovery.test.tsx
 *   - apps/desktop/renderer/src/features/settings/index.ts
 *   - apps/desktop/renderer/src/features/settings/settings-updates.test.tsx
 *   - apps/desktop/renderer/src/features/settings/settings.live.test.ts
 */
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
    updates: snapshot.updates ?? {
      status: "notChecked",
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
    case "checkForUpdates":
    case "downloadUpdate":
      return { type: intent.type };
    case "reviewUpdate":
      return { type: "openReleaseNotes" };
  }
}

export function createSettingsLiveService(api: DesktopSettingsApi): SettingsService {
  let cachedSnapshot: SettingsSnapshot | null = null;
  let invalidated = false;
  let unsubscribeUpdates: (() => void) | undefined;
  let latestUpdates: DocNestDesktopUpdates | undefined;
  const listeners = new Set<Parameters<SettingsService["subscribe"]>[0]>();

  async function refreshSnapshot() {
    const snapshot = await api.getSnapshot();
    cachedSnapshot = mapDesktopSettingsSnapshot(snapshot);
    if (latestUpdates) cachedSnapshot = { ...cachedSnapshot, updates: latestUpdates };
    invalidated = false;
    return cachedSnapshot;
  }
  return {
    refreshSnapshot,
    peekSnapshot: () => cachedSnapshot,
    async getSnapshot() {
      return invalidated ? refreshSnapshot() : cachedSnapshot ?? refreshSnapshot();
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
      if (!unsubscribeUpdates) unsubscribeUpdates = api.subscribeUpdates?.(updates => {
        latestUpdates = updates;
        if (cachedSnapshot) {
          cachedSnapshot = { ...cachedSnapshot, updates };
          for (const receive of listeners) receive({ type: "snapshotChanged", snapshot: cachedSnapshot });
        }
      });
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          invalidated = true;
          unsubscribeUpdates?.();
          unsubscribeUpdates = undefined;
          latestUpdates = undefined;
        }

      };
    },
  };
}
