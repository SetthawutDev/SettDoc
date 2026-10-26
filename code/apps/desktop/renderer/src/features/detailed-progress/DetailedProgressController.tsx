import { useFrontendState, useInteraction } from "../../services";
import { LoadFeedback } from "../../components";
import { DetailedProgress } from "./DetailedProgress";
import type { DetailedProgressService } from "./detailed-progress.types";

export function DetailedProgressController({
  onClose,
  service,
}: {
  onClose: () => void;
  service: DetailedProgressService;
}) {
  const { snapshot, error, retry } = useFrontendState(service);
  const actions = useInteraction();

  if (!snapshot) return <LoadFeedback error={error} retry={retry} label="Progress" />;

  return (
    <DetailedProgress
      snapshot={snapshot}
      pending={actions.pending.has("cancelRun") || (snapshot.activity === "idle" && actions.pending.has("retryRun"))}
      feedback={actions.feedback}
      onClose={onClose}
      onIntent={(intent) => void actions.run(intent.type, "Progress", () => service.perform(intent))}
    />
  );
}
