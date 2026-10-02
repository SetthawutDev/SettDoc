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
