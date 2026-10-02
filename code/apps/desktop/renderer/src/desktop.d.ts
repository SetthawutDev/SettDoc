export {};

declare global {
  interface DocNestDesktopDashboardSnapshot {
    connection: "connected" | "disconnected";
    background: "running" | "paused";
    storage: "available" | "unavailable";
    projects: Array<{
      projectKey: string;
      title: string;
      localPath: string | null;
      paused: boolean;
    }>;
  }

  type DocNestDesktopDashboardCommand =
    | { type: "setProjectPause"; projectKey: string; paused: boolean }
    | { type: "copyProjectPath"; projectKey: string }
    | { type: "openProjectFolder"; projectKey: string };

  interface DocNestDesktopProjectDetailsSnapshot {
    projectKey: string;
    title: string;
    notionRootUrl: string;
    localPath: string | null;
    paused: boolean;
    connection: "connected" | "disconnected";
    background: "running" | "paused";
    storage: "available" | "unavailable";
  }

  type DocNestDesktopProjectDetailsCommand =
    | { type: "setProjectPause"; paused: boolean }
    | { type: "copyProjectPath" }
    | { type: "openProjectFolder" };

  interface DocNestDesktopSettingsSnapshot {
    mainFolderPath: string | null;
    storageAvailable: boolean;
    globallyPaused: boolean;
    startAtLogin: boolean;
    appVersion: string;
    connectionStatus: "connected" | "disconnected";
    workspaceName: string | null;
    connectionValidation: "idle" | "invalidReplacement";
  }

  type DocNestDesktopSettingsCommand =
    | { type: "validateNotionToken"; token: string }
    | { type: "setStartAtLogin"; enabled: boolean }
    | { type: "setGlobalPause"; paused: boolean }
    | { type: "chooseMainFolder" }
    | { type: "copyMainFolderPath" };

  interface Window {
    docnest?: {
      dashboard: {
        getSnapshot(): Promise<DocNestDesktopDashboardSnapshot>;
        perform(
          command: DocNestDesktopDashboardCommand,
        ): Promise<DocNestDesktopDashboardSnapshot>;
      };
      projectDetails: {
        getSnapshot(
          projectKey: string,
        ): Promise<DocNestDesktopProjectDetailsSnapshot>;
        perform(
          projectKey: string,
          command: DocNestDesktopProjectDetailsCommand,
        ): Promise<DocNestDesktopProjectDetailsSnapshot>;
      };
      settings: {
        getSnapshot(): Promise<DocNestDesktopSettingsSnapshot>;
        perform(
          command: DocNestDesktopSettingsCommand,
        ): Promise<DocNestDesktopSettingsSnapshot>;
      };
    };
  }
}
