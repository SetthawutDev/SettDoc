/*
 * Purpose: Manages frontend snapshot across React renders, including the owning component's lifecycle.
 * Used by:
 *   - apps/desktop/renderer/src/services/index.ts
 *   - apps/desktop/renderer/src/services/useFrontendSnapshot.test.ts
 */
import { useEffect, useState } from "react";
import type { FrontendService } from "./FrontendService";

export interface SnapshotChangedEvent<TSnapshot> {
  type: "snapshotChanged";
  snapshot: TSnapshot;
}

export function useFrontendState<TSnapshot, TIntent, TEvent extends SnapshotChangedEvent<TSnapshot>>(
  service: FrontendService<TSnapshot, TIntent, TEvent>,
  initialSnapshot: TSnapshot | null = null,
) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState({ service, attempt, snapshot: initialSnapshot, error: false });
  // A replacement service must never render the previous project's data for a frame.
  const current = state.service === service && state.attempt === attempt ? state : null;

  useEffect(() => {
    let mounted = true;
    let updated = false;
    setState({ service, attempt, snapshot: initialSnapshot, error: false });
    const unsubscribe = service.subscribe((event) => {
      updated = true;
      if (mounted) setState(value => ({ ...value, snapshot: event.snapshot, error: false }));
    });
    void service.getSnapshot().then((initialSnapshot) => {
      if (mounted && !updated) setState(value => ({ ...value, snapshot: initialSnapshot }));
    }).catch(() => {
      if (mounted && !updated) setState(value => ({ ...value, error: true }));
    });
    return () => { mounted = false; unsubscribe(); };
  }, [service, attempt]);

  return { snapshot: current?.snapshot ?? null, error: current?.error ?? false,
    loading: !current?.snapshot, retry: () => setAttempt((value) => value + 1) };
}

export function useFrontendSnapshot<TSnapshot, TIntent, TEvent extends SnapshotChangedEvent<TSnapshot>>(
  service: FrontendService<TSnapshot, TIntent, TEvent>,
) {
  return useFrontendState(service).snapshot;
}
