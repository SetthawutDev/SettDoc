import { useFrontendSnapshot } from "../../services";
import { DetailedProgress } from "./DetailedProgress";
import type { DetailedProgressService } from "./detailed-progress.types";

export function DetailedProgressController({
  onClose,
  service,
}: {
  onClose: () => void;
  service: DetailedProgressService;
}) {
  const snapshot = useFrontendSnapshot(service);

  if (!snapshot) {
    return (
      <div className="dn-detailed-progress-loading" data-theme="dark" role="status">
        Loading progress…
      </div>
    );
  }

  return (
    <DetailedProgress
      snapshot={snapshot}
      onClose={onClose}
      onIntent={(intent) => void service.perform(intent)}
    />
  );
}
