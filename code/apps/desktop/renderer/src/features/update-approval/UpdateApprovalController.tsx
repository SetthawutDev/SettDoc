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
