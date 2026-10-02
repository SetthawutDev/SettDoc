import type { FrontendService, SnapshotChangedEvent } from "../../services";

export type QuitConfirmationPhase =
  | "awaitingChoice"
  | "stopping"
  | "continuing"
  | "continued"
  | "unableToStart";

export interface QuitConfirmationSnapshot {
  phase: QuitConfirmationPhase;
  activeProjectName?: string;
}

export type QuitConfirmationIntent =
  | { type: "quitAndStopSyncing" }
  | { type: "continueInBackground" }
  | { type: "retryContinueInBackground" };

export type QuitConfirmationEvent = SnapshotChangedEvent<QuitConfirmationSnapshot>;

export type QuitConfirmationService = FrontendService<
  QuitConfirmationSnapshot,
  QuitConfirmationIntent,
  QuitConfirmationEvent
>;
