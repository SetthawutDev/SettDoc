/*
 * Purpose: Owns change storage interaction state and connects service updates to presentation.
 * Used by:
 *   - apps/desktop/renderer/src/app/interaction-hardening.test.tsx
 *   - apps/desktop/renderer/src/components/LoadingSurface.test.tsx
 *   - apps/desktop/renderer/src/features/change-storage/index.ts
 */
import { useFrontendState, useInteraction } from "../../services";
import { LoadingSurface } from "../../components";
import { ChangeStorage } from "./ChangeStorage";
import type { ChangeStorageService } from "./change-storage.types";

export function ChangeStorageController({
  onCancel,
  service,
}: {
  onCancel: () => void | Promise<void>;
  service: ChangeStorageService;
}) {
  const { snapshot, error, retry, loading } = useFrontendState(service);
  const actions = useInteraction();

  const cancel = () => void actions.run("storage", "Close storage change", async () => { await onCancel(); });
  if (!snapshot || loading) return <LoadingSurface title="Change Storage" error={error} retry={retry} dialog onDismiss={cancel}
    pending={actions.pending.size > 0} feedback={actions.feedback} />;

  return (
    <ChangeStorage
      snapshot={snapshot}
      pending={actions.pending.size > 0}
      feedback={actions.feedback}
      onRefresh={retry}
      onCancel={cancel}
      onIntent={(intent) => void actions.run("storage", "Storage change", () => service.perform(intent))}
    />
  );
}
