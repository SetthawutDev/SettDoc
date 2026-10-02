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
