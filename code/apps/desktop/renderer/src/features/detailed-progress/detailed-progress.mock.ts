import { createMockFrontendService } from "../../mocks";
import type {
  DetailedProgressEvent,
  DetailedProgressService,
  DetailedProgressSnapshot,
} from "./detailed-progress.types";

export const detailedProgressMockSnapshot: DetailedProgressSnapshot = {
  projectName: "Core Engineering Handbook",
  requestedMode: "incremental",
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
