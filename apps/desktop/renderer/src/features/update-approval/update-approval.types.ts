/*
 * Purpose: Defines compile-time update approval shapes so adapters and presentation share an explicit contract.
 * Used by:
 *   - apps/desktop/renderer/src/features/update-approval/UpdateApproval.tsx
 *   - apps/desktop/renderer/src/features/update-approval/UpdateApprovalController.tsx
 *   - apps/desktop/renderer/src/features/update-approval/index.ts
 *   - apps/desktop/renderer/src/features/update-approval/update-approval.mock.ts
 */
import type { FrontendService, SnapshotChangedEvent } from "../../services";

export type UpdateApprovalPhase =
  | "awaitingDecision"
  | "verifying"
  | "waitingForSafePoint"
  | "handedOff"
  | "failure"
  | "deferred";

export interface UpdateApprovalSnapshot {
  installedVersion: string;
  availableVersion: string;
  phase: UpdateApprovalPhase;
}

export type UpdateApprovalIntent =
  | { type: "installUpdate" }
  | { type: "later" }
  | { type: "retryUpdate" };

export type UpdateApprovalEvent = SnapshotChangedEvent<UpdateApprovalSnapshot>;

export type UpdateApprovalService = FrontendService<
  UpdateApprovalSnapshot,
  UpdateApprovalIntent,
  UpdateApprovalEvent
>;
