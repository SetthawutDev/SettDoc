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
    stage: "root" | "hierarchy" | "overlap" | "destination";
    startedAt: number;
    pagesChecked: number;
    blocksChecked: number;
    currentPageTitle: string | null;
    projectsChecked: number;
    totalProjects: number;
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
          kind: "duplicate" | "overlap";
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

  interface DocNestDesktopSyncSnapshot {
    projectKey: string;
    activity: "idle" | "syncing" | "canceling";
    activeMode: "incremental" | "refresh_hierarchy" | "full" | null;
    startedAt?: string | null;
    progress?: { stage: string; completed: number; total: number } | { stage: string } | null;
    latestRun: null | {
      outcome: "success" | "partialSuccess" | "failed";
      completedAt: string;
      startedAt?: string;
      mode?: "incremental" | "refresh_hierarchy" | "full";
      counts: {
        successful: number;
        skipped: number;
        failed: number;
      };
      hasConflict: boolean;
      retryAvailable: boolean;
    };
  }

  type DocNestDesktopSyncCommand = {
    type: "runProject";
    projectKey: string;
    mode: "incremental" | "refresh_hierarchy" | "full";
  } | { type: "cancelProject"; projectKey: string }
    | { type: "retryProject"; projectKey: string };

  interface DocNestDesktopConflict {
    descriptor: string;
    projectName: string;
    fileName: string;
    localPath: string;
  }
  type DocNestDesktopConflictCommand = {
    projectKey: string;
    descriptor: string;
    action: "keep_local" | "replace_latest" | "later";
  };
  interface DocNestDesktopConflictsApi {
    getSnapshot(projectKey: string): Promise<{ status: "ready" | "unavailable"; conflict: DocNestDesktopConflict | null }>;
    perform(command: DocNestDesktopConflictCommand): Promise<{ status: "completed" | "stale" | "unavailable" }>;
  }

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
      conflicts: DocNestDesktopConflictsApi;
      addProject: {
        getSnapshot(): Promise<DocNestDesktopAddProjectSnapshot>;
        perform(
          command: DocNestDesktopAddProjectCommand,
        ): Promise<DocNestDesktopAddProjectSnapshot>;
      };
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
        getSnapshot(): Promise<DocNestDesktopSettingsSnapshot>;
        perform(
          command: DocNestDesktopSettingsCommand,
        ): Promise<DocNestDesktopSettingsSnapshot>;
      };
      sync: {
        getSnapshot(projectKey: string): Promise<DocNestDesktopSyncSnapshot>;
        perform(
          command: DocNestDesktopSyncCommand,
        ): Promise<DocNestDesktopSyncSnapshot>;
      };
    };
  }
}
