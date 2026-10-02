import type { FrontendService, SnapshotChangedEvent } from "../../services";

export type RemoveProjectPhase =
  | "confirm"
  | "chooseFiles"
  | "deleting"
  | "keptFiles"
  | "deletedManagedFiles"
  | "failure";

export interface RemoveProjectSnapshot {
  projectName: string;
  localPath: string;
  phase: RemoveProjectPhase;
  managedDeletionAvailable?: boolean;
  pending?: boolean;
}

export type RemoveProjectIntent =
  | { type: "continue" }
  | { type: "removeProject"; localFiles: "keep" | "deleteManaged" };

export type RemoveProjectEvent = SnapshotChangedEvent<RemoveProjectSnapshot>;

export type RemoveProjectService = FrontendService<
  RemoveProjectSnapshot,
  RemoveProjectIntent,
  RemoveProjectEvent
>;
