/*
 * Purpose: Owns update approval interaction state and connects service updates to presentation.
 * Used by:
 *   - apps/desktop/renderer/src/features/update-approval/index.ts
 */
import { useFrontendSnapshot } from "../../services";
import { UpdateApproval } from "./UpdateApproval";
import type { UpdateApprovalService } from "./update-approval.types";

export function UpdateApprovalController({ service }: { service: UpdateApprovalService }) {
  const snapshot = useFrontendSnapshot(service);

  if (!snapshot) return null;

  return (
    <UpdateApproval
      snapshot={snapshot}
      onIntent={(intent) => void service.perform(intent)}
    />
  );
}
