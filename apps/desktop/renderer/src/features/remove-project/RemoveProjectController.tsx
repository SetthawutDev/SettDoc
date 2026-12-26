/*
 * Purpose: Owns remove project interaction state and connects service updates to presentation.
 * Used by:
 *   - apps/desktop/renderer/src/features/remove-project/remove-project.test.tsx
 */
import { useFrontendSnapshot } from "../../services";
import { RemoveProject } from "./RemoveProject";
import type { RemoveProjectService } from "./remove-project.types";

export function RemoveProjectController({
  onCancel,
  service,
}: {
  onCancel: () => void;
  service: RemoveProjectService;
}) {
  const snapshot = useFrontendSnapshot(service);

  if (!snapshot) return null;

  return (
    <RemoveProject
      snapshot={snapshot}
      onCancel={onCancel}
      onIntent={(intent) => void service.perform(intent)}
    />
  );
}
