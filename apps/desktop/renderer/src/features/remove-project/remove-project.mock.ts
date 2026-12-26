/*
 * Purpose: Provides synthetic remove project state for previews and tests without accessing credentials or private documents.
 * Used by:
 *   - apps/desktop/renderer/src/components/page-reveal.test.tsx
 *   - apps/desktop/renderer/src/features/remove-project/index.ts
 *   - apps/desktop/renderer/src/features/remove-project/remove-project.test.tsx
 *   - tests/appearance/fixtures.tsx
 */
import { createMockFrontendService } from "../../mocks";
import type {
  RemoveProjectEvent,
  RemoveProjectService,
  RemoveProjectSnapshot,
} from "./remove-project.types";

export const removeProjectMockSnapshot: RemoveProjectSnapshot = {
  projectName: "Core Engineering Handbook",
  localPath: "/DocNest/Core Engineering Handbook",
  phase: "confirm",
};

export function createRemoveProjectMockService(
  initialSnapshot: RemoveProjectSnapshot = removeProjectMockSnapshot,
): RemoveProjectService {
  let current = initialSnapshot;

  return createMockFrontendService({
    initialSnapshot,
    onPerform(intent, control) {
      current = {
        ...current,
        phase:
          intent.type === "continue"
            ? "chooseFiles"
            : intent.localFiles === "keep"
              ? "keptFiles"
              : "deleting",
      };
      control.setSnapshot(current);
      control.emit({ type: "snapshotChanged", snapshot: current } satisfies RemoveProjectEvent);
    },
  });
}

export const removeProjectMockService = createRemoveProjectMockService();
