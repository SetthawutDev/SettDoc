/*
 * Purpose: Provides synthetic quit confirmation state for previews and tests without accessing credentials or private documents.
 * Used by:
 *   - apps/desktop/renderer/src/components/page-reveal.test.tsx
 *   - apps/desktop/renderer/src/features/quit-confirmation/index.ts
 *   - apps/desktop/renderer/src/features/quit-confirmation/quit-confirmation.test.tsx
 *   - tests/appearance/fixtures.tsx
 */
import { createMockFrontendService } from "../../mocks";
import type {
  QuitConfirmationEvent,
  QuitConfirmationService,
  QuitConfirmationSnapshot,
} from "./quit-confirmation.types";

export const quitConfirmationMockSnapshot: QuitConfirmationSnapshot = {
  phase: "awaitingChoice",
  activeProjectName: "Core Engineering Handbook",
};

export function createQuitConfirmationMockService(
  initialSnapshot: QuitConfirmationSnapshot = quitConfirmationMockSnapshot,
): QuitConfirmationService {
  let current = initialSnapshot;

  return createMockFrontendService({
    initialSnapshot,
    onPerform(intent, control) {
      current = {
        ...current,
        phase: intent.type === "quitAndStopSyncing" ? "stopping" : "continuing",
      };
      control.setSnapshot(current);
      control.emit({ type: "snapshotChanged", snapshot: current } satisfies QuitConfirmationEvent);
    },
  });
}

export const quitConfirmationMockService = createQuitConfirmationMockService();
