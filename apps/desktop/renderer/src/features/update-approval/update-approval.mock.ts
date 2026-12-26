/*
 * Purpose: Provides synthetic update approval state for previews and tests without accessing credentials or private documents.
 * Used by:
 *   - apps/desktop/renderer/src/components/page-reveal.test.tsx
 *   - apps/desktop/renderer/src/features/update-approval/index.ts
 *   - apps/desktop/renderer/src/features/update-approval/update-approval.test.tsx
 */
import { createMockFrontendService } from "../../mocks";
import type {
  UpdateApprovalEvent,
  UpdateApprovalService,
  UpdateApprovalSnapshot,
} from "./update-approval.types";

export const updateApprovalMockSnapshot: UpdateApprovalSnapshot = {
  installedVersion: "1.4.2",
  availableVersion: "1.5.0",
  phase: "awaitingDecision",
};

export function createUpdateApprovalMockService(
  initialSnapshot: UpdateApprovalSnapshot = updateApprovalMockSnapshot,
): UpdateApprovalService {
  let current = initialSnapshot;

  return createMockFrontendService({
    initialSnapshot,
    onPerform(intent, control) {
      current = {
        ...current,
        phase:
          intent.type === "later"
            ? "deferred"
            : "verifying",
      };
      control.setSnapshot(current);
      control.emit({ type: "snapshotChanged", snapshot: current } satisfies UpdateApprovalEvent);
    },
  });
}

export const updateApprovalMockService = createUpdateApprovalMockService();
