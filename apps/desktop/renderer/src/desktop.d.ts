/*
 * Purpose: Declares the isolated desktop bridge and IPC snapshot shapes visible to renderer TypeScript consumers.
 * Used by:
 *   - apps/desktop/renderer/src/app/DocNestApp.conflicts.test.tsx
 *   - apps/desktop/renderer/src/app/DocNestApp.progress.test.tsx
 *   - apps/desktop/renderer/src/app/DocNestApp.removal.test.tsx
 *   - apps/desktop/renderer/src/app/DocNestApp.storage.test.tsx
 *   - apps/desktop/renderer/src/app/DocNestApp.tsx
 *   - apps/desktop/renderer/src/app/interaction-hardening.test.tsx
 *   - apps/desktop/renderer/src/app/navigation-loading.test.tsx
 *   - apps/desktop/renderer/src/app/rel04-feedback.test.tsx
 *   - apps/desktop/renderer/src/app/routine-feedback.test.tsx
 *   - apps/desktop/renderer/src/app/ui-recovery.test.tsx
 *   - apps/desktop/renderer/src/components/SyncIssues.tsx
 *   - apps/desktop/renderer/src/components/SyncScheduleCountdown.test.tsx
 *   - apps/desktop/renderer/src/components/SyncScheduleCountdown.tsx
 *   - apps/desktop/renderer/src/components/automatic-sync-countdown-qa.test.tsx
 *   - apps/desktop/renderer/src/components/rel03-recovery.test.tsx
 *   - apps/desktop/renderer/src/components/sync-ui-integration.test.tsx
 *   - apps/desktop/renderer/src/features/add-project/ValidationProgress.tsx
 *   - apps/desktop/renderer/src/features/add-project/add-project.live.test.ts
 *   - apps/desktop/renderer/src/features/add-project/add-project.live.ts
 *   - apps/desktop/renderer/src/features/add-project/add-project.test.tsx
 *   - apps/desktop/renderer/src/features/add-project/add-project.types.ts
 *   - apps/desktop/renderer/src/features/change-storage/change-storage.live.ts
 *   - apps/desktop/renderer/src/features/dashboard/Dashboard.tsx
 *   - apps/desktop/renderer/src/features/dashboard/dashboard-loading.test.tsx
 *   - apps/desktop/renderer/src/features/dashboard/dashboard.live.test.ts
 *   - apps/desktop/renderer/src/features/dashboard/dashboard.live.ts
 *   - apps/desktop/renderer/src/features/dashboard/dashboard.types.ts
 *   - apps/desktop/renderer/src/features/detailed-progress/detailed-progress.live.test.ts
 *   - apps/desktop/renderer/src/features/detailed-progress/detailed-progress.live.ts
 *   - apps/desktop/renderer/src/features/detailed-progress/detailed-progress.types.ts
 *   - apps/desktop/renderer/src/features/project-details/project-details.live.test.ts
 *   - apps/desktop/renderer/src/features/project-details/project-details.live.ts
 *   - apps/desktop/renderer/src/features/project-details/project-details.types.ts
 *   - apps/desktop/renderer/src/features/projects/ProjectSyncStatus.tsx
 *   - apps/desktop/renderer/src/features/projects/project-sync-status.test.tsx
 *   - apps/desktop/renderer/src/features/projects/project-sync.live.test.ts
 *   - apps/desktop/renderer/src/features/projects/project-sync.live.ts
 *   - apps/desktop/renderer/src/features/projects/project-sync.types.ts
 *   - apps/desktop/renderer/src/features/projects/r05-live.test.ts
 *   - apps/desktop/renderer/src/features/projects/sync-mode.test.tsx
 *   - apps/desktop/renderer/src/features/projects/sync-mode.ts
 *   - apps/desktop/renderer/src/features/quit-confirmation/quit-confirmation.live.test.tsx
 *   - apps/desktop/renderer/src/features/quit-confirmation/quit-confirmation.live.tsx
 *   - apps/desktop/renderer/src/features/remove-project/remove-project.live.test.ts
 *   - apps/desktop/renderer/src/features/remove-project/remove-project.live.ts
 *   - apps/desktop/renderer/src/features/settings/settings-updates.test.tsx
 *   - apps/desktop/renderer/src/features/settings/settings.live.test.ts
 *   - apps/desktop/renderer/src/features/settings/settings.live.ts
 *   - apps/desktop/renderer/src/services/sync-feedback.test.ts
 *   - apps/desktop/renderer/src/services/sync-feedback.ts
 *   - apps/desktop/renderer/src/services/sync-recovery.ts
 *   - apps/desktop/renderer/tsconfig.json
 */
export {};
import type { SyncScheduleApi } from "./services/sync-schedule.types";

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
      hasUnresolvedConflict?: boolean;
    }>;
  }

  type DocNestDesktopDashboardCommand =
    | { type: "setProjectPause"; projectKey: string; paused: boolean }
    | { type: "copyProjectPath"; projectKey: string }
    | { type: "openProjectFolder"; projectKey: string };

  interface DocNestDesktopProjectDetailsTreeNode {
    key: string;
    name: string;
    kind: "folder" | "markdown";
    children?: DocNestDesktopProjectDetailsTreeNode[];
  }

  interface DocNestDesktopProjectDetailsSnapshot {
    hasUnresolvedConflict?: boolean;
    tree: DocNestDesktopProjectDetailsTreeNode[];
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
    | { type: "removeProjectKeepLocal" }
    | { type: "removeProjectDeleteManaged" }
    | { type: "revealProjectFile"; nodeKey: string }
    | { type: "setProjectPause"; paused: boolean }
    | { type: "copyProjectPath" }
    | { type: "openProjectFolder" };

  interface DocNestDesktopValidationProgress {
    stage: "root" | "registry" | "destination";
    waitingUntil: number | null;
  }

  interface DocNestDesktopAddProjectSnapshot {
    phase: "default" | "validationFailure" | "validated";
    notionRootUrl: string;
    validationProgress?: DocNestDesktopValidationProgress | null;
    connection: "connected" | "disconnected";
    destination: {
      status: "available" | "missing" | "unavailable";
      path: string | null;
    };
    failure:
      | null
      | { kind: "unavailableRoot" }
      | { kind: "destinationUnavailable" }
      | {
          kind: "duplicate";
          existingProjectTitle: string;
          existingProjectKey: string;
        };
    resolved:
      | null
      | {
          pageTitle: string;
          mirrorFolderName: string;
        };
  }

  type DocNestDesktopAddProjectCommand =
    | {
        type: "validateRoot";
        notionRootUrl: string;
      }
    | {
        type: "chooseDestination";
      }
    | {
        type: "registerValidatedProject";
        notionRootUrl: string;
        firstSync: "syncNow" | "syncLater";
      };

  interface DocNestDesktopUpdates {
    status: "notChecked" | "checking" | "upToDate" | "available" | "failed";
    currentVersion: string;
    availableVersion?: string;
    releaseUrl?: string;
    downloadAvailable: boolean;
  }

  interface DocNestDesktopSettingsSnapshot {
    updates?: DocNestDesktopUpdates;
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
    | { type: "checkForUpdates" }
    | { type: "downloadUpdate" }
    | { type: "openReleaseNotes" }
    | { type: "validateNotionToken"; token: string }
    | { type: "setStartAtLogin"; enabled: boolean }
    | { type: "setGlobalPause"; paused: boolean }
    | { type: "chooseMainFolder" }
    | { type: "copyMainFolderPath" };

  interface DocNestSyncIssue {
    kind: "ownership" | "inaccessible" | "cleanup" | "unknown";
    pageId?: string;
    relativePath?: string;
    scope?: "run" | "maintenance";
    code?: string;
  }

  interface DocNestSyncMaintenance {
    status: "pending" | "unavailable";
    pendingCount?: number;
    missingPageCount?: number;
    issues: DocNestSyncIssue[];
  }

  interface DocNestDesktopSyncSnapshot {
    projectKey: string;
    activity: "idle" | "syncing" | "canceling";
    activeMode: "incremental" | "refresh_hierarchy" | "full" | null;
    startedAt?: string | null;
    progress?: { stage: string; completed: number; total: number } | { stage: string } | null;
    maintenance?: DocNestSyncMaintenance | null;
    latestRun: null | {
      outcome: "success" | "partialSuccess" | "failed" | "canceled";
      completedAt: string;
      startedAt?: string;
      mode?: "incremental" | "refresh_hierarchy" | "full";
      counts: {
        successful: number;
        skipped: number;
        failed: number;
      };
      issues?: DocNestSyncIssue[];
      issueCount?: number;
      retryAvailable: boolean;
    };
  }

  type DocNestDesktopSyncCommand = {
    type: "runProject";
    projectKey: string;
    mode: "incremental" | "refresh_hierarchy" | "full";
  } | { type: "requestSync"; projectKey: string }
    | { type: "cancelProject"; projectKey: string }
    | { type: "retryProject"; projectKey: string };

  type DocNestDesktopSyncCommandResult = DocNestDesktopSyncSnapshot | { rejection: DocNestSyncIssue };

  interface Window {
    docnest?: {
      lifecycle?: {
        getSnapshot(): Promise<import("./features/quit-confirmation/quit-confirmation.types").QuitConfirmationSnapshot | null>;
        perform(command: import("./features/quit-confirmation/quit-confirmation.types").QuitConfirmationIntent | { type: "cancel" }): Promise<import("./features/quit-confirmation/quit-confirmation.types").QuitConfirmationSnapshot | null>;
        subscribe(listener: (snapshot: import("./features/quit-confirmation/quit-confirmation.types").QuitConfirmationSnapshot | null) => void): () => void;
      };
      storageChange?: {
        getSnapshot(): Promise<import("./features/change-storage/change-storage.types").ChangeStorageSnapshot | null>;
        perform(command: { type: "selectCandidate" | "moveExistingMirrors" | "createFreshMirrors" | "cancel" }): Promise<import("./features/change-storage/change-storage.types").ChangeStorageSnapshot | null>;
      };
      addProject: {
        getSnapshot(): Promise<DocNestDesktopAddProjectSnapshot>;
        perform(
          command: DocNestDesktopAddProjectCommand,
        ): Promise<DocNestDesktopAddProjectSnapshot>;
      };
      syncSchedule?: SyncScheduleApi;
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
          command: { type: "removeProjectKeepLocal" | "removeProjectDeleteManaged" },
        ): Promise<DocNestDesktopProjectDetailsSnapshot | { status: "removed"; localFiles: "kept" | "deletedManaged" } | { status: "failed" }>;
        perform(
          projectKey: string,
          command: DocNestDesktopProjectDetailsCommand,
        ): Promise<DocNestDesktopProjectDetailsSnapshot>;
      };
      settings: {
        subscribeUpdates?(listener: (updates: DocNestDesktopUpdates) => void): () => void;
        getSnapshot(): Promise<DocNestDesktopSettingsSnapshot>;
        perform(
          command: DocNestDesktopSettingsCommand,
        ): Promise<DocNestDesktopSettingsSnapshot>;
      };
      sync: {
        getSnapshot(projectKey: string): Promise<DocNestDesktopSyncSnapshot>;
        perform(
          command: DocNestDesktopSyncCommand,
        ): Promise<DocNestDesktopSyncCommandResult>;
      };
    };
  }
}
