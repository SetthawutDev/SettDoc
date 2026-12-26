/*
 * Purpose: Owns settings interaction state and connects service updates to presentation.
 * Used by:
 *   - apps/desktop/renderer/src/app/interaction-hardening.test.tsx
 *   - apps/desktop/renderer/src/app/navigation-loading.test.tsx
 *   - apps/desktop/renderer/src/app/routine-feedback.test.tsx
 *   - apps/desktop/renderer/src/app/ui-recovery.test.tsx
 *   - apps/desktop/renderer/src/features/settings/index.ts
 *   - apps/desktop/renderer/src/features/settings/settings-loading.test.tsx
 *   - apps/desktop/renderer/src/features/settings/settings-updates.test.tsx
 *   - apps/desktop/renderer/src/features/settings/settings.test.tsx
 */
import { useMemo } from "react";
import { useFrontendState, useInteraction, interactionKey, actionLabels, actionSuccess, actionFeedbackOptions } from "../../services";
import { Settings } from "./Settings";
import type { SettingsIntent, SettingsService } from "./settings.types";

export interface SettingsControllerProps {
  service: SettingsService;
  onBack: () => void;
  onStorageSelected?: () => Promise<void>;
}

export function SettingsController({ onBack, service, onStorageSelected }: SettingsControllerProps) {
  const reader = useMemo(() => ({ ...service, getSnapshot: () => service.refreshSnapshot?.() ?? service.getSnapshot() }), [service]);
  const { snapshot, error, retry } = useFrontendState(reader, service.peekSnapshot?.() ?? null);
  const actions = useInteraction();

  const handleIntent = async (intent: SettingsIntent) => {
    let tokenAccepted = false;
    const completed = await actions.run(interactionKey(intent), actionLabels[intent.type] ?? "Action", async () => {
      await service.perform(intent);
      if (intent.type === "validateToken") {
        const result = await service.getSnapshot();
        tokenAccepted = result.connection.status === "connected" && result.connection.validation === "idle";
      }
      if (intent.type === "changeStorageLocation") await onStorageSelected?.();
    }, actionSuccess[intent.type], actionFeedbackOptions(intent));
    if (!completed) return false;
    if (intent.type === "validateToken") return tokenAccepted;
    return true;
  };

  return (
    <Settings
      snapshot={snapshot}
      loadError={error}
      onRetry={retry}
      pending={actions.pending}
      feedback={actions.feedback}
      onBack={onBack}
      onIntent={handleIntent}
    />
  );
}
