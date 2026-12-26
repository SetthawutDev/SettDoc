/*
 * Purpose: Manages sync schedule across React renders, including the owning component's lifecycle.
 * Used by:
 *   - apps/desktop/renderer/src/components/SyncScheduleCountdown.tsx
 *   - apps/desktop/renderer/src/features/dashboard/Dashboard.tsx
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { SyncScheduleApi, SyncScheduleSnapshot } from "./sync-schedule.types";

// Dashboard changes refresh eligibility; polling also observes automatic runs
// while the Dashboard is idle. Tick display time separately from IPC reads.
export function useSyncSchedule(api: SyncScheduleApi | undefined, refreshKey: unknown) {
  const [snapshot, setSnapshot] = useState<SyncScheduleSnapshot | null>(null);
  const requestRefresh = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    setSnapshot(null);
    let mounted = true;
    let inFlight: Promise<void> | null = null;
    let pendingRefresh = false;
    function refresh(): Promise<void> {
      if (!api || !mounted) return Promise.resolve();
      if (inFlight) { pendingRefresh = true; return inFlight; }
      inFlight = (async () => {
        do {
          pendingRefresh = false;
          try {
            const next = await api.getSnapshot();
            if (mounted) setSnapshot(next);
          } catch { if (mounted) setSnapshot(null); }
        } while (mounted && pendingRefresh);
      })().finally(() => { inFlight = null; });
      return inFlight;
    }
    requestRefresh.current = refresh;
    const timer = api ? window.setInterval(() => { void refresh(); }, 5000) : undefined;
    const onVisible = () => { if (!document.hidden) void refresh(); };
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      mounted = false;
      requestRefresh.current = async () => {};
      window.clearInterval(timer);
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [api]);
  useEffect(() => { requestRefresh.current(); }, [api, refreshKey]);
  const refresh = useCallback(() => requestRefresh.current(), []);
  return { snapshot: api ? snapshot : null, refresh };
}
