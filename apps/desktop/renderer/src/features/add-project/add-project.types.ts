/*
 * Purpose: Defines compile-time add project shapes so adapters and presentation share an explicit contract.
 * Used by:
 *   - apps/desktop/renderer/src/features/add-project/AddProject.tsx
 *   - apps/desktop/renderer/src/features/add-project/AddProjectController.tsx
 *   - apps/desktop/renderer/src/features/add-project/add-project.live.ts
 *   - apps/desktop/renderer/src/features/add-project/add-project.mock.ts
 *   - apps/desktop/renderer/src/features/add-project/add-project.test.tsx
 *   - apps/desktop/renderer/src/features/add-project/index.ts
 */
import type { FrontendService, SnapshotChangedEvent } from "../../services";

export type AddProjectPhase = "default" | "validating" | "validationFailure" | "validated";
export type AddProjectConnection = "connected" | "disconnected";
export type AddProjectDestinationStatus = "available" | "missing" | "unavailable";
export type AddProjectFailureKind = "unavailableRoot" | "destinationUnavailable" | "duplicate";
export type FirstSyncChoice = "syncNow" | "syncLater";

export interface AddProjectSnapshot {
  phase: AddProjectPhase;
  notionRootUrl: string;
  validationProgress?: DocNestDesktopValidationProgress;
  connection: AddProjectConnection;
  destination: {
    status: AddProjectDestinationStatus;
    path?: string;
  };
  failure?: {
    kind: AddProjectFailureKind;
    existingProjectTitle?: string;
    existingProjectKey?: string;
  };
  resolved?: {
    pageTitle: string;
    mirrorFolderName: string;
  };
}

export type AddProjectIntent =
  | { type: "validateRoot"; notionRootUrl: string }
  | { type: "chooseDestination" }
  | {
      type: "addProject";
      notionRootUrl: string;
      firstSync: FirstSyncChoice;
    }
  | { type: "openExistingProject"; projectKey: string }
  | { type: "openSettings" };

export type AddProjectEvent = SnapshotChangedEvent<AddProjectSnapshot>;

export type AddProjectService = FrontendService<
  AddProjectSnapshot,
  AddProjectIntent,
  AddProjectEvent
>;
