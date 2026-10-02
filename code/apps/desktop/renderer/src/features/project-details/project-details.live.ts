import type {
  ProjectDetailsIntent,
  ProjectDetailsService,
  ProjectDetailsSnapshot,
} from "./project-details.types";

export type DesktopProjectDetailsApi = NonNullable<
  Window["docnest"]
>["projectDetails"];

export function mapDesktopProjectDetailsSnapshot(
  snapshot: DocNestDesktopProjectDetailsSnapshot,
): ProjectDetailsSnapshot {
  return {
    projectKey: snapshot.projectKey,
    title: snapshot.title,
    notionRootUrl: snapshot.notionRootUrl,
    localPath: snapshot.localPath ?? "Not configured",
    activity: "idle",
    condition:
      snapshot.storage === "unavailable"
        ? "storageUnavailable"
        : snapshot.connection === "disconnected"
          ? "offline"
          : snapshot.background === "paused"
            ? "pausedGlobally"
            : snapshot.paused
              ? "pausedProject"
              : "normal",
    tree: [],
  };
}

function mapIntent(
  intent: ProjectDetailsIntent,
): DocNestDesktopProjectDetailsCommand | null {
  switch (intent.type) {
    case "copyPath":
      return { type: "copyProjectPath" };
    case "openFolder":
      return { type: "openProjectFolder" };
    case "pauseProject":
      return { type: "setProjectPause", paused: true };
    case "resumeProject":
      return { type: "setProjectPause", paused: false };
    case "revealFile":
    case "syncProject":
    case "viewProgress":
    case "cancelRun":
    case "retryProject":
    case "reviewConflict":
    case "removeProject":
      return null;
  }
}

export function createProjectDetailsLiveService(
  projectKey: string,
  api: DesktopProjectDetailsApi,
): ProjectDetailsService {
  let cachedSnapshot: ProjectDetailsSnapshot | null = null;
  const listeners = new Set<Parameters<ProjectDetailsService["subscribe"]>[0]>();

  return {
    async getSnapshot() {
      if (cachedSnapshot !== null) return cachedSnapshot;
      cachedSnapshot = mapDesktopProjectDetailsSnapshot(
        await api.getSnapshot(projectKey),
      );
      return cachedSnapshot;
    },

    async perform(intent) {
      const command = mapIntent(intent);
      if (command === null) return;

      cachedSnapshot = mapDesktopProjectDetailsSnapshot(
        await api.perform(projectKey, command),
      );
      const event = { type: "snapshotChanged", snapshot: cachedSnapshot } as const;
      for (const listener of listeners) listener(event);
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
