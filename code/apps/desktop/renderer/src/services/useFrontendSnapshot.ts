import { useEffect, useState } from "react";
import type { FrontendService } from "./FrontendService";

export interface SnapshotChangedEvent<TSnapshot> {
  type: "snapshotChanged";
  snapshot: TSnapshot;
}

export function useFrontendState<TSnapshot, TIntent, TEvent extends SnapshotChangedEvent<TSnapshot>>(
  service: FrontendService<TSnapshot, TIntent, TEvent>,
) {
  const [snapshot, setSnapshot] = useState<TSnapshot | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let mounted = true;
    let updated = false;
    setSnapshot(null);
    setError(false);
    const unsubscribe = service.subscribe((event) => {
      updated = true;
      if (mounted) { setSnapshot(event.snapshot); setError(false); }
    });
    void service.getSnapshot().then((initialSnapshot) => {
      if (mounted && !updated) setSnapshot(initialSnapshot);
    }).catch(() => {
      if (mounted && !updated) setError(true);
    });
    return () => { mounted = false; unsubscribe(); };
  }, [service, attempt]);

  return { snapshot, error, retry: () => setAttempt((value) => value + 1) };
}

export function useFrontendSnapshot<TSnapshot, TIntent, TEvent extends SnapshotChangedEvent<TSnapshot>>(
  service: FrontendService<TSnapshot, TIntent, TEvent>,
) {
  return useFrontendState(service).snapshot;
}
