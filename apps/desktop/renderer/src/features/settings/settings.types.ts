/*
 * Purpose: Defines compile-time settings shapes so adapters and presentation share an explicit contract.
 * Used by:
 *   - apps/desktop/renderer/src/features/settings/Settings.tsx
 *   - apps/desktop/renderer/src/features/settings/SettingsController.tsx
 *   - apps/desktop/renderer/src/features/settings/index.ts
 *   - apps/desktop/renderer/src/features/settings/settings-loading.test.tsx
 *   - apps/desktop/renderer/src/features/settings/settings-updates.test.tsx
 *   - apps/desktop/renderer/src/features/settings/settings.live.test.ts
 *   - apps/desktop/renderer/src/features/settings/settings.live.ts
 *   - apps/desktop/renderer/src/features/settings/settings.mock.ts
 *   - apps/desktop/renderer/src/features/settings/settings.test.tsx
 */
import type { FrontendService, SnapshotChangedEvent } from "../../services";

export type SettingsConnectionStatus = "connected" | "disconnected" | "validating";
export type SettingsConnectionValidation = "idle" | "invalidReplacement";
export type SettingsStorageStatus = "available" | "unavailable";
export type SettingsBackgroundStatus = "running" | "paused" | "unableToStart";
export type SettingsUpdateStatus = "notChecked" | "checking" | "upToDate" | "available" | "failed";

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
    releaseUrl?: string;
    downloadAvailable?: boolean;
  };
}

export type SettingsIntent =
  | { type: "validateToken"; token: string }
  | { type: "copyStoragePath" }
  | { type: "changeStorageLocation" }
  | { type: "setStartAtLogin"; enabled: boolean }
  | { type: "pauseAll" }
  | { type: "resumeAll" }
  | { type: "reviewUpdate" }
  | { type: "checkForUpdates" }
  | { type: "downloadUpdate" };

export type SettingsEvent = SnapshotChangedEvent<SettingsSnapshot>;

export type SettingsService = FrontendService<
  SettingsSnapshot,
  SettingsIntent,
  SettingsEvent
> & { peekSnapshot?: () => SettingsSnapshot | null; refreshSnapshot?: () => Promise<SettingsSnapshot> };
