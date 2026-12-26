/*
 * Purpose: Defines compile-time change storage shapes so adapters and presentation share an explicit contract.
 * Used by:
 *   - apps/desktop/renderer/src/app/DocNestApp.storage.test.tsx
 *   - apps/desktop/renderer/src/desktop.d.ts
 *   - apps/desktop/renderer/src/features/change-storage/ChangeStorage.tsx
 *   - apps/desktop/renderer/src/features/change-storage/ChangeStorageController.tsx
 *   - apps/desktop/renderer/src/features/change-storage/change-storage.live.test.ts
 *   - apps/desktop/renderer/src/features/change-storage/change-storage.live.ts
 *   - apps/desktop/renderer/src/features/change-storage/change-storage.mock.ts
 *   - apps/desktop/renderer/src/features/change-storage/index.ts
 */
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
