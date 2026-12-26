/*
 * Purpose: Defines compile-time quit confirmation shapes so adapters and presentation share an explicit contract.
 * Used by:
 *   - apps/desktop/renderer/src/desktop.d.ts
 *   - apps/desktop/renderer/src/features/quit-confirmation/QuitConfirmation.tsx
 *   - apps/desktop/renderer/src/features/quit-confirmation/QuitConfirmationController.tsx
 *   - apps/desktop/renderer/src/features/quit-confirmation/index.ts
 *   - apps/desktop/renderer/src/features/quit-confirmation/quit-confirmation.live.test.tsx
 *   - apps/desktop/renderer/src/features/quit-confirmation/quit-confirmation.live.tsx
 *   - apps/desktop/renderer/src/features/quit-confirmation/quit-confirmation.mock.ts
 */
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
