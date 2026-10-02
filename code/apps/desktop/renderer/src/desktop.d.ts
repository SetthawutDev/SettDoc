export {};

declare global {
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
      settings: {
        getSnapshot(): Promise<DocNestDesktopSettingsSnapshot>;
        perform(
          command: DocNestDesktopSettingsCommand,
        ): Promise<DocNestDesktopSettingsSnapshot>;
      };
    };
  }
}
