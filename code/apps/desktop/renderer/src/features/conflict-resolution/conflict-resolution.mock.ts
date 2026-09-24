import { createMockFrontendService } from "../../mocks";
import type {
  ConflictResolutionEvent,
  ConflictResolutionService,
  ConflictResolutionSnapshot,
} from "./conflict-resolution.types";

export const conflictResolutionMockSnapshot: ConflictResolutionSnapshot = {
  projectName: "Core Engineering Handbook",
  fileName: "Release Process.md",
  localPath: "/DocNest/Core Engineering Handbook/Guides/Release Process.md",
  phase: "unresolved",
};

export function createConflictResolutionMockService(
  initialSnapshot: ConflictResolutionSnapshot = conflictResolutionMockSnapshot,
): ConflictResolutionService {
  let current = initialSnapshot;

  return createMockFrontendService({
    initialSnapshot,
    onPerform(intent, control) {
      const phase =
        intent.type === "keepLocal"
          ? "keepingLocal"
          : intent.type === "replaceWithLatest" || intent.type === "retryReplacement"
            ? "replacing"
            : "deferred";
      current = { ...current, phase };
      control.setSnapshot(current);
      control.emit({ type: "snapshotChanged", snapshot: current } satisfies ConflictResolutionEvent);
    },
  });
}

export const conflictResolutionMockService = createConflictResolutionMockService();
