/*
 * Purpose: Provides synthetic detailed progress state for previews and tests without accessing credentials or private documents.
 * Used by:
 *   - apps/desktop/renderer/src/app/routine-feedback.test.tsx
 *   - apps/desktop/renderer/src/components/LoadingSurface.test.tsx
 *   - apps/desktop/renderer/src/components/page-reveal.test.tsx
 *   - apps/desktop/renderer/src/features/detailed-progress/detailed-progress.test.tsx
 *   - apps/desktop/renderer/src/features/detailed-progress/index.ts
 *   - tests/appearance/fixtures.tsx
 *   - tests/appearance/ui-integrate-01-fixture.tsx
 *   - tests/appearance/ui-recovery-01-fixture.tsx
 */
import { createMockFrontendService } from "../../mocks";
import type {
  DetailedProgressEvent,
  DetailedProgressService,
  DetailedProgressSnapshot,
} from "./detailed-progress.types";

export const detailedProgressMockSnapshot: DetailedProgressSnapshot = {
  projectName: "Core Engineering Handbook",
  activity: "syncing",
  condition: "normal",
  elapsedTime: "02:14",
  progress: {
    kind: "determinate",
    completed: 142,
    total: 210,
    stage: "Writing Markdown files…",
  },
  cancelable: true,
};

export function createDetailedProgressMockService(
  initialSnapshot: DetailedProgressSnapshot = detailedProgressMockSnapshot,
): DetailedProgressService {
  let current = initialSnapshot;

  return createMockFrontendService({
    initialSnapshot,
    onPerform(intent, control) {
      if (intent.type === "cancelRun") {
        current = { ...current, activity: "canceling", cancelable: false };
      } else {
        current = {
          ...current,
          activity: "syncing",
          progress: { kind: "indeterminate", stage: "Discovering pages…" },
          latestRun: undefined,
          cancelable: true,
        };
      }

      control.setSnapshot(current);
      control.emit({ type: "snapshotChanged", snapshot: current } satisfies DetailedProgressEvent);
    },
  });
}

export const detailedProgressMockService = createDetailedProgressMockService();
