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
