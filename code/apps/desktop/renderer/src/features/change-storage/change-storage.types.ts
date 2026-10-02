import type { ProgressValue } from "../../components";
import type { FrontendService, SnapshotChangedEvent } from "../../services";

export type ChangeStoragePhase =
  | "choice"
  | "moving"
  | "creatingFresh"
  | "moved"
  | "createdFresh"
  | "invalidDestination"
  | "originalUnavailable"
  | "failure";

export interface ChangeStorageSnapshot {
  currentPath: string;
  newPath: string;
  phase: ChangeStoragePhase;
  progress?: ProgressValue;
  recoveryRequired?: boolean;
}

export type ChangeStorageIntent =
  | { type: "moveExistingMirrors" }
  | { type: "createFreshMirrors" };

export type ChangeStorageEvent = SnapshotChangedEvent<ChangeStorageSnapshot>;

export type ChangeStorageService = FrontendService<
  ChangeStorageSnapshot,
  ChangeStorageIntent,
  ChangeStorageEvent
>;
