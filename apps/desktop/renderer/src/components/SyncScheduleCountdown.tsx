/*
 * Purpose: Presents Sync Schedule Countdown behavior and translates user interaction through the renderer's typed service boundary.
 * Used by:
 *   - apps/desktop/renderer/src/components/ProjectCountdown.tsx
 *   - apps/desktop/renderer/src/components/SyncScheduleCountdown.test.tsx
 *   - apps/desktop/renderer/src/components/sync-ui-integration.test.tsx
 *   - apps/desktop/renderer/src/features/dashboard/Dashboard.tsx
 */
import { useEffect, useId, useRef, useState } from "react";
import type { SyncScheduleSnapshot } from "../services/sync-schedule.types";
import { useSyncSchedule } from "../services/useSyncSchedule";
import { Button } from "./Button";
import { ActionFeedback } from "./ActionFeedback";
import { useInteraction } from "../services/useInteraction";
import "./sync-schedule-countdown.css";

export function formatScheduleCountdown(eligibleAt: number, now: number) {
  const seconds = Math.ceil((eligibleAt - now) / 1000);
  if (seconds <= 0) return "Due";
  if (seconds >= 3600) return `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m`;
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

export interface SyncScheduleCountdownProps {
  snapshot: SyncScheduleSnapshot | null;
  onSetPaused?: (paused: boolean) => Promise<void>;
  onOpenSettings?: () => void;
}

// Service subscriptions and asynchronous updates belong to this component lifecycle, including
// navigation away from the current surface.
export function SyncScheduleCountdown({ snapshot, onSetPaused, onOpenSettings }: SyncScheduleCountdownProps) {
  const actions = useInteraction();
  const paused = snapshot?.status === "paused";
  const available = snapshot != null && snapshot.status !== "unavailable" && !!onSetPaused;
  const pending = actions.pending.has("globalPause");
  const enabled = snapshot?.status === "running";
  const scheduleState = snapshot?.status ?? "unavailable";
  const actionLabel = paused ? "Resume Auto-Sync" : "Pause Auto-Sync";
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    panel.current?.focus();
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); setOpen(false); trigger.current?.focus(); }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  const state = snapshot?.activeMode ? "syncing" : snapshot?.status ?? "unavailable";
  const description = state === "syncing" ? `Syncing · ${paused ? "Auto-Sync Paused" : "Auto-Sync Enabled"}`
    : state === "paused" ? "Auto-Sync Paused"
    : state === "running" ? "Auto-Sync Enabled" : "Schedule Unavailable";
  return (
    <div className="dn-sync-schedule" ref={root} data-state={state} onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
    }}>
      <button type="button" className="dn-sync-schedule__trigger" ref={trigger}
        aria-label={description} title={description} aria-expanded={open} aria-haspopup="dialog" aria-controls={open ? id : undefined}
        onClick={() => setOpen((value) => !value)} onKeyDown={(event) => {
          if (event.key === "ArrowDown") { event.preventDefault(); setOpen(true); }
        }}>
        <svg className="dn-sync-schedule__icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          {state === "syncing" ? <><path d="M21 12a9 9 0 0 0-15-6L3 8V3M3 12a9 9 0 0 0 15 6l3-2v5" /><path d="M3 8h5m13 9h-5" /></>
            : state === "paused" ? <><path d="M8 5v14M16 5v14" strokeWidth="4" /></>
            : <><circle cx="12" cy="12" r="10" /><path d="M12 6v6l4 2" /></>}
        </svg>
        <span>{description}</span>
        <svg className="dn-sync-schedule__chevron" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="m6 9 6 6 6-6" /></svg>
      </button>
      {open ? <div className="dn-sync-schedule__popover" id={id} ref={panel} role="dialog" aria-label="Sync Schedule" aria-describedby={`${id}-note`} tabIndex={-1}>
        <div className="dn-sync-schedule__heading">
          <strong>Sync Schedule</strong>
          <span className="dn-sync-schedule__badge" data-status={scheduleState}>
            <span aria-hidden="true" />{scheduleState === "running" ? "Active" : paused ? "Paused" : "Unavailable"}
          </span>
        </div>
        <div className="dn-sync-schedule__control" data-status={scheduleState}>
          <span className="dn-sync-schedule__control-icon" aria-hidden="true">
            <svg className="dn-sync-schedule__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              {enabled ? <><path d="M21 12a9 9 0 0 0-15-6L3 8V3M3 12a9 9 0 0 0 15 6l3-2v5" /><path d="M3 8h5m13 9h-5" /></> : <path d="M8 5v14M16 5v14" strokeWidth="4" />}
            </svg>
          </span>
          <div className="dn-sync-schedule__control-label"><span>Auto-Sync</span><small>
            {pending ? "Updating…" : !available ? "Disabled" : enabled ? "Enabled" : "Off"}
          </small></div>
          <button type="button" role="switch" aria-label="Auto-Sync" aria-checked={enabled}
            className="dn-sync-schedule__switch" disabled={!available || pending} aria-busy={pending}
            aria-describedby={`${id}-action-note`} onClick={() => {
              if (!available || pending) return;
              void actions.run("globalPause", actionLabel, () => onSetPaused!(!paused));
            }}><span aria-hidden="true" /></button>
        </div>
        <div className="dn-sync-schedule__context">
          <p id={`${id}-action-note`}>{!available ? "Check Settings to restore automatic scheduling."
            : paused ? "Scheduled synchronization is paused."
            : "Pausing prevents new automatic syncs. Active work continues."}</p>
          {!available && onOpenSettings ? <Button variant="utility" size="compact" onClick={onOpenSettings}>Settings</Button> : null}
        </div>
        {actions.feedback?.error ? <ActionFeedback feedback={actions.feedback} /> : null}
        <p className="dn-sync-schedule__note" id={`${id}-note`}>Project cards show the next automatic synchronization.</p>
      </div> : null}
    </div>
  );
}

export function DashboardSyncSchedule({ refreshKey, onOpenSettings }: { refreshKey: unknown; onOpenSettings?: () => void }) {
  const { snapshot, refresh } = useSyncSchedule(window.docnest?.syncSchedule, refreshKey);
  return <GlobalSyncControl snapshot={snapshot} refresh={refresh} onOpenSettings={onOpenSettings} />;
}

export function GlobalSyncControl({ snapshot, refresh, onOpenSettings }: { snapshot: SyncScheduleSnapshot | null; refresh: () => Promise<void>; onOpenSettings?: () => void }) {
  const settings = window.docnest?.settings;
  return <SyncScheduleCountdown snapshot={snapshot} onOpenSettings={onOpenSettings} onSetPaused={settings ? async (paused) => {
    try {
      const confirmed = await settings.perform({ type: "setGlobalPause", paused });
      if (confirmed.globallyPaused !== paused) throw new Error("Automatic sync state was not confirmed.");
    } finally {
      // Also reconcile after errors: persistence may have succeeded before an IPC failure.
      await refresh();
    }
  } : undefined} />;
}
