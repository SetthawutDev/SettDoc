/*
 * Purpose: Defines compile-time remove project shapes so adapters and presentation share an explicit contract.
 * Used by:
 *   - apps/desktop/renderer/src/features/remove-project/RemoveProject.tsx
 *   - apps/desktop/renderer/src/features/remove-project/RemoveProjectController.tsx
 *   - apps/desktop/renderer/src/features/remove-project/index.ts
 *   - apps/desktop/renderer/src/features/remove-project/remove-project.live.test.ts
 *   - apps/desktop/renderer/src/features/remove-project/remove-project.live.ts
 *   - apps/desktop/renderer/src/features/remove-project/remove-project.mock.ts
 *   - apps/desktop/renderer/src/features/remove-project/remove-project.test.tsx
 */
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
