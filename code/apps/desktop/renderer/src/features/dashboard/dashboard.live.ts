import type {
  DashboardIntent,
  DashboardService,
  DashboardSnapshot,
} from "./dashboard.types";

export type DesktopDashboardApi = NonNullable<Window["docnest"]>["dashboard"];

export function mapDesktopDashboardSnapshot(
  snapshot: DocNestDesktopDashboardSnapshot,
): DashboardSnapshot {
  return {
    connection: snapshot.connection,
    background: snapshot.background,
    storage: snapshot.storage,
    projects: snapshot.projects.map((project) => ({
      key: project.projectKey,
      title: project.title,
      localPath: project.localPath ?? "Not configured",
      activity: "idle",
      condition:
        snapshot.storage === "unavailable"
          ? "storageUnavailable"
          : snapshot.connection === "disconnected"
            ? "offline"
            : snapshot.background === "paused"
              ? "pausedGlobally"
              : project.paused
                ? "pausedProject"
                : "normal",
    })),
  };
}

function mapIntent(intent: DashboardIntent): DocNestDesktopDashboardCommand | null {
  switch (intent.type) {
    case "copyPath":
      return { type: "copyProjectPath", projectKey: intent.projectKey };
    case "openFolder":
      return { type: "openProjectFolder", projectKey: intent.projectKey };
    case "pauseProject":
      return {
        type: "setProjectPause",
        projectKey: intent.projectKey,
        paused: true,
      };
    case "resumeProject":
      return {
        type: "setProjectPause",
        projectKey: intent.projectKey,
        paused: false,
      };
    case "addProject":
    case "openSettings":
    case "openProject":
    case "syncAll":
    case "syncProject":
    case "viewProgress":
    case "cancelRun":
    case "retryProject":
    case "reviewConflict":
      return null;
  }
}

export function createDashboardLiveService(api: DesktopDashboardApi): DashboardService {
  let cachedSnapshot: DashboardSnapshot | null = null;
  const listeners = new Set<Parameters<DashboardService["subscribe"]>[0]>();

  return {
    async getSnapshot() {
      if (cachedSnapshot !== null) return cachedSnapshot;
      cachedSnapshot = mapDesktopDashboardSnapshot(await api.getSnapshot());
      return cachedSnapshot;
    },

    async perform(intent) {
      const command = mapIntent(intent);
      if (command === null) return;

      cachedSnapshot = mapDesktopDashboardSnapshot(await api.perform(command));
      const event = { type: "snapshotChanged", snapshot: cachedSnapshot } as const;
      for (const listener of listeners) listener(event);
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
