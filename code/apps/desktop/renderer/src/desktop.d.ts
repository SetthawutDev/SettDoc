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

  interface DocNestDesktopSettingsSnapshot {
    mainFolderPath: string | null;
    storageAvailable: boolean;
    globallyPaused: boolean;
    startAtLogin: boolean;
    appVersion: string;
  }

  type DocNestDesktopSettingsCommand =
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
      settings: {
        getSnapshot(): Promise<DocNestDesktopSettingsSnapshot>;
        perform(
          command: DocNestDesktopSettingsCommand,
        ): Promise<DocNestDesktopSettingsSnapshot>;
      };
    };
  }
}
