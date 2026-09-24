import { useEffect, useState } from "react";
import type { FrontendService } from "./FrontendService";

export interface SnapshotChangedEvent<TSnapshot> {
  type: "snapshotChanged";
  snapshot: TSnapshot;
}

export function useFrontendSnapshot<
  TSnapshot,
  TIntent,
  TEvent extends SnapshotChangedEvent<TSnapshot>,
>(service: FrontendService<TSnapshot, TIntent, TEvent>) {
  const [snapshot, setSnapshot] = useState<TSnapshot | null>(null);

  useEffect(() => {
    let mounted = true;
    const unsubscribe = service.subscribe((event) => {
      if (mounted) {
        setSnapshot(event.snapshot);
      }
    });

    void service.getSnapshot().then((initialSnapshot) => {
      if (mounted) {
        setSnapshot(initialSnapshot);
      }
    });

    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [service]);

  return snapshot;
}
