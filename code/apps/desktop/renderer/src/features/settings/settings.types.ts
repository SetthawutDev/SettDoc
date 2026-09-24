import type { FrontendService, SnapshotChangedEvent } from "../../services";

export type SettingsConnectionStatus = "connected" | "disconnected" | "validating";
export type SettingsConnectionValidation = "idle" | "invalidReplacement";
export type SettingsStorageStatus = "available" | "unavailable";
export type SettingsBackgroundStatus = "running" | "paused" | "unableToStart";
export type SettingsUpdateStatus = "upToDate" | "available" | "failed";

export interface SettingsSnapshot {
  connection: {
    status: SettingsConnectionStatus;
    workspaceName?: string;
    validation: SettingsConnectionValidation;
    hasInaccessibleProjects: boolean;
  };
  storage: {
    status: SettingsStorageStatus;
    mainFolderPath: string;
  };
  background: {
    status: SettingsBackgroundStatus;
    startAtLogin: boolean;
  };
  updates: {
    status: SettingsUpdateStatus;
    currentVersion: string;
    availableVersion?: string;
  };
}

export type SettingsIntent =
  | { type: "validateToken"; token: string }
  | { type: "copyStoragePath" }
  | { type: "changeStorageLocation" }
  | { type: "setStartAtLogin"; enabled: boolean }
  | { type: "pauseAll" }
  | { type: "resumeAll" }
  | { type: "reviewUpdate" };

export type SettingsEvent = SnapshotChangedEvent<SettingsSnapshot>;

export type SettingsService = FrontendService<
  SettingsSnapshot,
  SettingsIntent,
  SettingsEvent
>;
