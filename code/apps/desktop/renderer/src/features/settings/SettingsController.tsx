import { useFrontendSnapshot } from "../../services";
import { Settings } from "./Settings";
import type { SettingsIntent, SettingsService } from "./settings.types";

export interface SettingsControllerProps {
  service: SettingsService;
  onBack: () => void;
}

export function SettingsController({ onBack, service }: SettingsControllerProps) {
  const snapshot = useFrontendSnapshot(service);

  if (!snapshot) {
    return (
      <div className="dn-settings-loading" data-theme="dark" role="status">
        Loading Settings…
      </div>
    );
  }

  const handleIntent = async (intent: SettingsIntent) => {
    await service.perform(intent);
  };

  return (
    <Settings
      snapshot={snapshot}
      onBack={onBack}
      onIntent={(intent) => void handleIntent(intent)}
    />
  );
}
