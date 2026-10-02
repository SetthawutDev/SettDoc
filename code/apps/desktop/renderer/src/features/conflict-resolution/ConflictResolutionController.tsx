import { useFrontendSnapshot } from "../../services";
import { ConflictResolution } from "./ConflictResolution";
import type { ConflictResolutionService } from "./conflict-resolution.types";

export function ConflictResolutionController({
  service,
}: {
  service: ConflictResolutionService;
}) {
  const snapshot = useFrontendSnapshot(service);

  if (!snapshot) return null;

  return (
    <ConflictResolution
      snapshot={snapshot}
      onIntent={(intent) => void service.perform(intent)}
    />
  );
}
