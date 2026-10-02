import { createMockFrontendService } from "../../mocks";
import type {
  ChangeStorageEvent,
  ChangeStorageService,
  ChangeStorageSnapshot,
} from "./change-storage.types";

export const changeStorageMockSnapshot: ChangeStorageSnapshot = {
  currentPath: "/Users/alex/Documents/DocNest",
  newPath: "/Volumes/Workspace/DocNest",
  phase: "choice",
};

export function createChangeStorageMockService(
  initialSnapshot: ChangeStorageSnapshot = changeStorageMockSnapshot,
): ChangeStorageService {
  let current = initialSnapshot;

  return createMockFrontendService({
    initialSnapshot,
    onPerform(intent, control) {
      current = {
        ...current,
        phase: intent.type === "moveExistingMirrors" ? "moving" : "creatingFresh",
        progress: { kind: "indeterminate" },
      };
      control.setSnapshot(current);
      control.emit({ type: "snapshotChanged", snapshot: current } satisfies ChangeStorageEvent);
    },
  });
}

export const changeStorageMockService = createChangeStorageMockService();
