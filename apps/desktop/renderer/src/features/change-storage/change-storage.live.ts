/*
 * Purpose: Adapts the approved desktop bridge into change storage view state and user actions; privileged work stays behind IPC.
 * Used by:
 *   - apps/desktop/renderer/src/app/DocNestApp.tsx
 *   - apps/desktop/renderer/src/app/interaction-hardening.test.tsx
 *   - apps/desktop/renderer/src/features/change-storage/change-storage.live.test.ts
 */
import type { ChangeStorageService, ChangeStorageSnapshot } from "./change-storage.types";
export function createChangeStorageLiveService(
  api: NonNullable<Window["docnest"]>["storageChange"],
  onCompleted: () => void,
): ChangeStorageService {
  let cached: ChangeStorageSnapshot | null = null;
  let pending = false;
  const listeners = new Set<Parameters<ChangeStorageService["subscribe"]>[0]>();
  function publish(snapshot: ChangeStorageSnapshot) {
    cached = snapshot;
    for (const listener of listeners) listener({ type: "snapshotChanged", snapshot });
  }
  return {
    async getSnapshot() {
      const state = await api!.getSnapshot();
      if (!state) throw new Error("No storage change is pending.");
      cached = state;
      return state;
    },
    async perform(intent) {
      if (pending || !cached || cached.recoveryRequired || !["choice", "failure", "originalUnavailable"].includes(cached.phase)) return;
      pending = true;
      publish({ ...cached, phase: intent.type === "moveExistingMirrors" ? "moving" : "creatingFresh" });
      try {
        const state = await api!.perform(intent);
        if (state) {
          publish(state);
          if (state.phase === "moved" || state.phase === "createdFresh") {
            await api!.perform({ type: "cancel" });
            onCompleted();
          }
        }
      } catch (error) {
        // Query the authoritative state after transport failure; do not claim rollback.
        const state = await api!.getSnapshot().catch(() => null);
        if (state) publish(state);
        if (!state || !["moved", "createdFresh"].includes(state.phase)) throw error;
      } finally { pending = false; }
    },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}
