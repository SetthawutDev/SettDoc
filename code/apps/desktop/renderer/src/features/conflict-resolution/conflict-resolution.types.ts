import type { FrontendService, SnapshotChangedEvent } from "../../services";

export type ConflictResolutionPhase =
  | "unresolved"
  | "keepingLocal"
  | "replacing"
  | "deferred"
  | "replacementUnavailable";

export interface ConflictResolutionSnapshot {
  failure?: boolean;
  projectName: string;
  fileName: string;
  localPath: string;
  phase: ConflictResolutionPhase;
}

export type ConflictResolutionIntent =
  | { type: "keepLocal" }
  | { type: "replaceWithLatest" }
  | { type: "later" }
  | { type: "retryReplacement" };

export type ConflictResolutionEvent = SnapshotChangedEvent<ConflictResolutionSnapshot | null>;

export type ConflictResolutionService = FrontendService<
  ConflictResolutionSnapshot | null,
  ConflictResolutionIntent,
  ConflictResolutionEvent
>;
