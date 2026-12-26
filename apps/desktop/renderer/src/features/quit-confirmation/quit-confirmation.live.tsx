/*
 * Purpose: Adapts the approved desktop bridge into quit confirmation view state and user actions; privileged work stays behind IPC.
 * Used by:
 *   - apps/desktop/renderer/src/app/DocNestApp.tsx
 *   - apps/desktop/renderer/src/features/quit-confirmation/quit-confirmation.live.test.tsx
 */
import { useEffect, useMemo, useState } from "react";
import { QuitConfirmationController } from "./QuitConfirmationController";
import type { QuitConfirmationService, QuitConfirmationSnapshot } from "./quit-confirmation.types";

type LifecycleApi = NonNullable<NonNullable<Window["docnest"]>["lifecycle"]>;
export function createQuitConfirmationLiveService(api: LifecycleApi, initial: QuitConfirmationSnapshot): QuitConfirmationService {
  let current = initial;
  const listeners = new Set<Parameters<QuitConfirmationService["subscribe"]>[0]>();
  const publish = (snapshot: QuitConfirmationSnapshot | null) => {
    if (!snapshot) return;
    current = snapshot;
    for (const listener of listeners) listener({ type: "snapshotChanged", snapshot });
  };
  return {
    async getSnapshot() { return current; },
    async perform(intent) { publish(await api.perform(intent)); },
    subscribe(listener) {
      listeners.add(listener);
      const unsubscribe = api.subscribe(publish);
      return () => { listeners.delete(listener); unsubscribe(); };
    },
  };
}
// Service subscriptions and asynchronous updates belong to this component lifecycle, including
// navigation away from the current surface.
export function LifecycleQuitOverlay({ api }: { api: LifecycleApi }) {
  const [snapshot, setSnapshot] = useState<QuitConfirmationSnapshot | null>(null);
  useEffect(() => {
    let active = true;
    let changed = false;
    const unsubscribe = api.subscribe((next) => { changed = true; if (active) setSnapshot(next); });
    void api.getSnapshot().then((next) => { if (active && !changed) setSnapshot(next); });
    return () => { active = false; unsubscribe(); };
  }, [api]);
  const service = useMemo(() => snapshot ? createQuitConfirmationLiveService(api, snapshot) : null, [api, snapshot]);
  if (!service) return null;
  return <QuitConfirmationController service={service} onCancel={() => { void api.perform({ type: "cancel" }); }} />;
}
