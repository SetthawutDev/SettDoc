import { useFrontendState, useInteraction } from "../../services";
import { LoadFeedback } from "../../components";
import { ChangeStorage } from "./ChangeStorage";
import type { ChangeStorageService } from "./change-storage.types";

export function ChangeStorageController({
  onCancel,
  service,
}: {
  onCancel: () => void | Promise<void>;
  service: ChangeStorageService;
}) {
  const { snapshot, error, retry } = useFrontendState(service);
  const actions = useInteraction();

  if (!snapshot) return <LoadFeedback error={error} retry={retry} label="Storage change" />;

  return (
    <ChangeStorage
      snapshot={snapshot}
      pending={actions.pending.size > 0}
      feedback={actions.feedback}
      onRefresh={retry}
      onCancel={() => void actions.run("storage", "Close storage change", async () => { await onCancel(); })}
      onIntent={(intent) => void actions.run("storage", "Storage change", () => service.perform(intent))}
    />
  );
}
