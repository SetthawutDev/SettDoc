import { useFrontendState, useInteraction } from "../../services";
import { LoadFeedback } from "../../components";
import { ConflictResolution } from "./ConflictResolution";
import type { ConflictResolutionService } from "./conflict-resolution.types";

export function ConflictResolutionController({
  service,
}: {
  service: ConflictResolutionService;
}) {
  const { snapshot, error, retry } = useFrontendState(service);
  const actions = useInteraction();

  if (!snapshot) return <LoadFeedback error={error} retry={retry} label="Conflict resolution" />;

  return (
    <ConflictResolution
      snapshot={snapshot}
      pending={actions.pending.size > 0}
      feedback={actions.feedback}
      onIntent={(intent) => void actions.run("decision", "Conflict resolution", () => service.perform(intent))}
    />
  );
}
