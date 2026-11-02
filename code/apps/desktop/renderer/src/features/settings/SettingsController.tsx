import { useFrontendState, useInteraction, interactionKey, actionLabels, actionSuccess, actionFeedbackOptions } from "../../services";
import { SettingsLoading } from "./SettingsLoading";
import { Settings } from "./Settings";
import type { SettingsIntent, SettingsService } from "./settings.types";

export interface SettingsControllerProps {
  service: SettingsService;
  onBack: () => void;
  onStorageSelected?: () => Promise<void>;
}

export function SettingsController({ onBack, service, onStorageSelected }: SettingsControllerProps) {
  const { snapshot, error, retry, loading } = useFrontendState(service);
  const actions = useInteraction();

  if (!snapshot || loading) return <SettingsLoading error={error} retry={retry} onBack={onBack} />;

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
      pending={actions.pending}
      feedback={actions.feedback}
      onBack={onBack}
      onIntent={handleIntent}
    />
  );
}
