import { useEffect, useState } from "react";
import type { FrontendService } from "./FrontendService";

export interface SnapshotChangedEvent<TSnapshot> {
  type: "snapshotChanged";
  snapshot: TSnapshot;
}

export function useFrontendState<TSnapshot, TIntent, TEvent extends SnapshotChangedEvent<TSnapshot>>(
  service: FrontendService<TSnapshot, TIntent, TEvent>,
  minimumLoadingMs = 450,
) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState({ service, attempt, snapshot: null as TSnapshot | null, error: false, elapsed: false });
  // A replacement service must never render the previous project's data for a frame.
  const current = state.service === service && state.attempt === attempt ? state : null;

  useEffect(() => {
    let mounted = true;
    let updated = false;
    setState({ service, attempt, snapshot: null, error: false, elapsed: minimumLoadingMs === 0 });
    const loadingTimer = minimumLoadingMs > 0 ? setTimeout(() => {
      if (mounted) setState(value => ({ ...value, elapsed: true }));
    }, minimumLoadingMs) : undefined;
    const unsubscribe = service.subscribe((event) => {
      updated = true;
      if (mounted) setState(value => ({ ...value, snapshot: event.snapshot, error: false }));
    });
    void service.getSnapshot().then((initialSnapshot) => {
      if (mounted && !updated) setState(value => ({ ...value, snapshot: initialSnapshot }));
    }).catch(() => {
      if (mounted && !updated) setState(value => ({ ...value, error: true }));
    });
    return () => { mounted = false; clearTimeout(loadingTimer); unsubscribe(); };
  }, [service, attempt, minimumLoadingMs]);

  return { snapshot: current?.snapshot ?? null, error: current?.error ?? false,
    loading: !current?.snapshot || !current.elapsed, retry: () => setAttempt((value) => value + 1) };
}

export function useFrontendSnapshot<TSnapshot, TIntent, TEvent extends SnapshotChangedEvent<TSnapshot>>(
  service: FrontendService<TSnapshot, TIntent, TEvent>,
) {
  return useFrontendState(service, 0).snapshot;
}
