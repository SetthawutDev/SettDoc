import type { FrontendService, SnapshotChangedEvent } from "../../services";

export type AddProjectPhase = "default" | "validating" | "validationFailure" | "validated";
export type AddProjectConnection = "connected" | "disconnected";
export type AddProjectDestinationStatus = "available" | "missing" | "unavailable";
export type AddProjectFailureKind = "unavailableRoot" | "destinationUnavailable" | "duplicate" | "overlap";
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
