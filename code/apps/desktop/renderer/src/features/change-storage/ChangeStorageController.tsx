import { useFrontendSnapshot } from "../../services";
import { ChangeStorage } from "./ChangeStorage";
import type { ChangeStorageService } from "./change-storage.types";

export function ChangeStorageController({
  onCancel,
  service,
}: {
  onCancel: () => void;
  service: ChangeStorageService;
}) {
  const snapshot = useFrontendSnapshot(service);

  if (!snapshot) return null;

  return (
    <ChangeStorage
      snapshot={snapshot}
      onCancel={onCancel}
      onIntent={(intent) => void service.perform(intent)}
    />
  );
}
