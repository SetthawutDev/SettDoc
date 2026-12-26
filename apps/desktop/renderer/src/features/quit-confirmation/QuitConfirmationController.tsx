/*
 * Purpose: Owns quit confirmation interaction state and connects service updates to presentation.
 * Used by:
 *   - apps/desktop/renderer/src/features/quit-confirmation/index.ts
 *   - apps/desktop/renderer/src/features/quit-confirmation/quit-confirmation.live.tsx
 */
import { useFrontendSnapshot } from "../../services";
import { QuitConfirmation } from "./QuitConfirmation";
import type { QuitConfirmationService } from "./quit-confirmation.types";

export function QuitConfirmationController({
  onCancel,
  service,
}: {
  onCancel: () => void;
  service: QuitConfirmationService;
}) {
  const snapshot = useFrontendSnapshot(service);

  if (!snapshot) return null;

  return (
    <QuitConfirmation
      snapshot={snapshot}
      onCancel={onCancel}
      onIntent={(intent) => void service.perform(intent)}
    />
  );
}
