/*
 * Purpose: Presents dashboard behavior and translates user interaction through the renderer's typed service boundary.
 * Used by:
 *   - apps/desktop/renderer/src/components/rel02-classification.test.tsx
 *   - apps/desktop/renderer/src/components/rel03-recovery.test.tsx
 *   - apps/desktop/renderer/src/features/dashboard/Dashboard.tsx
 *   - apps/desktop/renderer/src/features/dashboard/manual-sync.test.tsx
 *   - apps/desktop/renderer/src/features/projects/sync-mode.test.tsx
 */
import { ProjectCountdown } from "../../components/ProjectCountdown";
import type { ProjectSchedule } from "../../services/sync-schedule.types";
import { manualSyncUnavailableReason } from "../projects/manual-sync-reason";
import { syncModeLabel } from "../projects/sync-mode";
import { ProjectSyncStatus, presentRunOutcome } from "../projects";
import { SyncRecovery } from "../../components/SyncIssues";
import { interactionKey } from "../../services";
import { useCopyConfirmation } from "../../services/useCopyConfirmation";
import { Button, Panel, ProgressBlock, SyncAction } from "../../components";
import type { DashboardIntent, DashboardProject } from "./dashboard.types";

function CardIcon({ name }: { name: "folder" | "copy" | "open" | "sync" | "pause" | "resume" | "cancel" | "check" | "info" | "attention" | "pending" }) {
  const paths = {
    pending: "M5 12h.01 M12 12h.01 M19 12h.01",
    folder: "M2 5h6l2 2h12v12H2z",
    copy: "M9 9h12v12H9z M15 5V2H2v13h3",
    open: "M14 3h7v7 M21 3 10 14 M10 3H3v18h18v-7",
    sync: "M20 7a9 9 0 0 0-15-2L2 8m0-6v6h6 M4 17a9 9 0 0 0 15 2l3-3m0 6v-6h-6",
    pause: "M8 5v14 M16 5v14",
    resume: "m8 4 12 8-12 8z",
    cancel: "m6 6 12 12 M18 6 6 18",
    check: "M9 12l2 2 4-5 M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0",
    info: "M12 11v6 M12 7h.01 M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0",
    attention: "m12 3 10 18H2z M12 9v5 M12 17h.01",
  };
  return <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={name === "pending" ? 3 : 1.6} strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}

export function ProjectCard({ pending = new Set(), project, schedule, globalAutoSyncPaused = false, onIntent }: {
  pending?: ReadonlySet<string>;
  project: DashboardProject;
  schedule?: ProjectSchedule;
  globalAutoSyncPaused?: boolean;
  onIntent: (intent: DashboardIntent) => void | Promise<boolean | void>;
}) {
  const busy = (type: string) => pending.has(interactionKey({ type, projectKey: project.key }));
  const active = project.activity !== "idle";
  const canceling = project.activity === "canceling";
  const unavailable = project.condition === "offline" || project.condition === "storageUnavailable";
  const individuallyPaused = Boolean(project.projectPaused) || project.condition === "pausedProject";
  const paused = individuallyPaused || globalAutoSyncPaused || project.condition === "pausedGlobally";
  const outcome = project.latestRun ? presentRunOutcome(project.latestRun) : null;
  const state = active ? "syncing" : unavailable || project.maintenance || (outcome && outcome.label !== "Synced")
    ? "attention" : outcome ? "synced" : "initial";
  const syncReason = manualSyncUnavailableReason(project, busy("syncProject") || busy("retryProject") || busy("pauseProject") || busy("resumeProject") ||
    pending.has(":syncAll"));
  const syncUnavailable = Boolean(syncReason);
  const pathConfigured = project.localPath !== "Not configured";
  const send = (type: "copyPath" | "openFolder" | "openProject" | "pauseProject" | "resumeProject" | "viewProgress" | "cancelRun" | "retryProject") =>
    onIntent({ type, projectKey: project.key });
  const { copied, copy } = useCopyConfirmation(project.key + project.localPath, () => send("copyPath"));
  const stage = project.activity === "queued" ? "Queued — waiting to synchronize" : canceling ? "Canceling…" : project.progress?.stage;
  return (
    <Panel className="dn-dashboard-card" data-status={state}
      title={<span className="dn-dashboard-card__heading">
        <span className="dn-dashboard-card__dot" aria-hidden="true" />
        <button className="dn-dashboard-card__title" type="button" onClick={() => void send("openProject")}>{project.title}</button>
      </span>}
      actions={<span className="dn-dashboard-card__badges"><ProjectSyncStatus snapshot={project} /></span>}
    >
      <div className="dn-dashboard-card__content">
        <div className="dn-dashboard-card__information">
          {active ? <ProgressBlock label="Project progress" progress={project.progress ?? { kind: "indeterminate" }} stage={stage ?? "Synchronizing…"} />
            : <div className="dn-dashboard-card__message">
              <CardIcon name={state === "synced" ? "check" : state === "attention" ? "attention" : "info"} />
              <div>
                <p>{project.latestRun ? `Latest completed synchronization: ${project.latestRun.when}` : "Ready for initial synchronization."}</p>
                {project.latestRun ? <p className="dn-dashboard-card__summary">
                  {syncModeLabel(project.latestRun.mode) ? `${syncModeLabel(project.latestRun.mode)} · ` : ""}
                  {project.latestRun.counts.successful} successful, {project.latestRun.counts.skipped} skipped, {project.latestRun.counts.failed} failed
                </p> : <span className="dn-dashboard-card__summary">No previous sync</span>}
              </div>
            </div>}
        </div>
        <ProjectCountdown activity={project.activity} activeMode={project.activeMode} schedule={schedule} paused={paused} unavailable={unavailable} />
      </div>
      <SyncRecovery condition={project.condition} run={project.latestRun} maintenance={project.maintenance} compact historical collapseHistory={active}
        onOpenSettings={() => void onIntent({ type: "openSettings" })} onOpenFolder={() => void send("openFolder")} />
      <footer className="dn-dashboard-card__footer">
        <div className="dn-dashboard-card__path">
          <CardIcon name="folder" />
          <span title={project.localPath} aria-label={`${project.title} local path`}>{project.localPath}</span>
          <Button className="dn-dashboard-card__icon-button" size="compact" aria-label={busy("copyPath") ? "Copying…" : "Copy Path"}
            aria-busy={busy("copyPath")} title={copied ? `Path copied for ${project.title}` : "Copy Path"}
            disabled={!pathConfigured || busy("copyPath")} onClick={() => void copy()}>
            <span className="dn-dashboard-card__copy-icons" data-copied={copied}>
              <span className="dn-dashboard-card__copy-idle"><CardIcon name="copy" /></span>
              <span className="dn-dashboard-card__copy-confirmed"><CardIcon name="check" /></span>
            </span>
          </Button>
          <Button className="dn-dashboard-card__icon-button" size="compact" aria-label="Open Folder" aria-busy={busy("openFolder")}
            title={busy("openFolder") ? "Opening folder…" : "Open Folder"} disabled={!pathConfigured || busy("openFolder") || project.condition === "storageUnavailable"}
            onClick={() => void send("openFolder")}><CardIcon name={busy("openFolder") ? "pending" : "open"} /></Button>
        </div>
        <div className="dn-dashboard-card__actions">
          {active && !canceling ? <Button size="compact" onClick={() => void send("viewProgress")}>View Progress</Button> : null}
          <Button size="compact" aria-label="View Details" onClick={() => void send("openProject")}>Details</Button>
          {individuallyPaused ? <Button size="compact" disabled={busy("resumeProject")} aria-busy={busy("resumeProject")} onClick={() => void send("resumeProject")}>
            <CardIcon name={busy("resumeProject") ? "pending" : "resume"} />Resume
          </Button> : project.condition !== "pausedGlobally" && !canceling ? <Button size="compact" disabled={busy("pauseProject")} aria-busy={busy("pauseProject")} onClick={() => void send("pauseProject")}>
            <CardIcon name={busy("pauseProject") ? "pending" : "pause"} />Pause
          </Button> : null}
          {active && !canceling && project.cancelable ? <Button size="compact" variant="destructive" disabled={busy("cancelRun")} onClick={() => void send("cancelRun")}>
            <CardIcon name="cancel" />Cancel
          </Button> : canceling ? <Button size="compact" disabled>Canceling…</Button> : null}
          {project.latestRun?.retryAvailable ? <Button className="dn-dashboard-card__retry" size="compact" disabled={syncUnavailable} onClick={() => void send("retryProject")}>
            <CardIcon name="sync" />Retry
          </Button> : null}
          <SyncAction label="Sync" size="compact" disabled={syncUnavailable} unavailableReason={syncReason} pending={busy("syncProject")}
            onSync={mode => onIntent({ type: "syncProject", projectKey: project.key, ...(mode ? { mode } : {}) })} />
        </div>
      </footer>
      {syncReason ? <p className="dn-dashboard-card__availability">{syncReason}</p> : null}
    </Panel>
  );
}
