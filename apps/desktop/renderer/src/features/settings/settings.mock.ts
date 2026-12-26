/*
 * Purpose: Provides synthetic settings state for previews and tests without accessing credentials or private documents.
 * Used by:
 *   - apps/desktop/renderer/src/app/routine-feedback.test.tsx
 *   - apps/desktop/renderer/src/components/page-reveal.test.tsx
 *   - apps/desktop/renderer/src/features/settings/index.ts
 *   - apps/desktop/renderer/src/features/settings/settings-loading.test.tsx
 *   - apps/desktop/renderer/src/features/settings/settings-updates.test.tsx
 *   - apps/desktop/renderer/src/features/settings/settings.test.tsx
 *   - tests/appearance/fixtures.tsx
 *   - tests/appearance/ui-integrate-01-fixture.tsx
 *   - tests/appearance/ui-recovery-01-fixture.tsx
 */
import { createMockFrontendService } from "../../mocks";
import type {
  SettingsEvent,
  SettingsIntent,
  SettingsService,
  SettingsSnapshot,
} from "./settings.types";

export const settingsMockSnapshot: SettingsSnapshot = {
  connection: {
    status: "connected",
    workspaceName: "Northstar Workspace",
    validation: "idle",
    hasInaccessibleProjects: false,
  },
  storage: {
    status: "available",
    mainFolderPath: "~/Documents/DocNest",
  },
  background: {
    status: "running",
    startAtLogin: true,
  },
  updates: {
    status: "available",
    currentVersion: "1.4.0",
    availableVersion: "1.5.0",
    downloadAvailable: true,
    releaseUrl: "https://github.com/SetthawutDev/SettDoc/releases/tag/v1.5.0",
  },
};

export function createSettingsMockService(
  initialSnapshot: SettingsSnapshot = settingsMockSnapshot,
): SettingsService {
  let snapshot = initialSnapshot;

  return createMockFrontendService<SettingsSnapshot, SettingsIntent, SettingsEvent>({
    initialSnapshot,
    onPerform(intent, control) {
      if (intent.type === "setStartAtLogin") {
        snapshot = {
          ...snapshot,
          background: { ...snapshot.background, startAtLogin: intent.enabled },
        };
      } else if (intent.type === "pauseAll") {
        snapshot = {
          ...snapshot,
          background: { ...snapshot.background, status: "paused" },
        };
      } else if (intent.type === "resumeAll") {
        snapshot = {
          ...snapshot,
          background: { ...snapshot.background, status: "running" },
        };
      } else if (intent.type === "validateToken") {
        snapshot = {
          ...snapshot,
          connection: {
            ...snapshot.connection,
            status: "connected",
            validation: "idle",
          },
        };
      } else {
        return;
      }

      control.setSnapshot(snapshot);
      control.emit({ type: "snapshotChanged", snapshot });
    },
  });
}

export const settingsMockService = createSettingsMockService();
