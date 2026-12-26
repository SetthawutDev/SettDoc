/*
 * Purpose: Presents dashboard behavior and translates user interaction through the renderer's typed service boundary.
 * Used by:
 *   - apps/desktop/renderer/src/app/navigation-loading.test.tsx
 *   - apps/desktop/renderer/src/app/ui-recovery.test.tsx
 *   - apps/desktop/renderer/src/components/SyncScheduleCountdown.test.tsx
 *   - apps/desktop/renderer/src/components/automatic-sync-countdown-qa.test.tsx
 *   - apps/desktop/renderer/src/components/page-reveal.test.tsx
 *   - apps/desktop/renderer/src/components/rel03-recovery.test.tsx
 *   - apps/desktop/renderer/src/components/sync-ui-integration.test.tsx
 *   - apps/desktop/renderer/src/features/dashboard/DashboardController.tsx
 *   - apps/desktop/renderer/src/features/dashboard/dashboard.test.tsx
 *   - apps/desktop/renderer/src/features/dashboard/index.ts
 *   - apps/desktop/renderer/src/features/projects/project-sync-status.test.tsx
 *   - tests/appearance/fixtures.tsx
 *   - tests/appearance/r05-sync-ui-fixture.tsx
 *   - tests/appearance/ui-integrate-01-fixture.tsx
 *   - tests/appearance/ui-recovery-01-fixture.tsx
 */
import { useSyncSchedule } from "../../services/useSyncSchedule";
import { projectPausedSyncReason } from "../projects/manual-sync-reason";
import { canManuallySyncDashboard, canManuallySyncProject } from "./manual-sync";
import type { ActionFeedbackState } from "../../components";
import {
  ActionFeedback,
  Button,
  Callout,
  IconButton,
  MainWindowShell,
  Panel,
  StatusBadge,
  SyncAction,
} from "../../components";
import { ProjectCard } from "./ProjectCard";
import { GlobalSyncControl } from "../../components/SyncScheduleCountdown";
import type {
  DashboardBackground,
  DashboardIntent,
  DashboardSnapshot,
} from "./dashboard.types";
import "./dashboard.css";

const backgroundPresentation: Record<
  DashboardBackground,
  { label: "Running" | "Paused" | "Unable to Start"; tone: "success" | "neutral" | "error" }
> = {
  running: { label: "Running", tone: "success" },
  paused: { label: "Paused", tone: "neutral" },
  unableToStart: { label: "Unable to Start", tone: "error" },
};

export interface DashboardProps {
  feedback?: ActionFeedbackState | null;
  pending?: ReadonlySet<string>;
  snapshot: DashboardSnapshot;
  onIntent: (intent: DashboardIntent) => void | Promise<boolean | void>;
}

export function Dashboard({ pending = new Set(), feedback, snapshot, onIntent }: DashboardProps) {
  const schedule = useSyncSchedule(window.docnest?.syncSchedule, snapshot);
  const projects = [...snapshot.projects].sort((left, right) =>
    left.title.localeCompare(right.title),
  );
  const syncPending = pending.has(":syncAll") || [...pending].some((key) => key.endsWith(":sync"));
  const projectActionPending = [...pending].some((key) => key.endsWith(":pause"));
  const syncAllReason = snapshot.connection === "disconnected" ? "Connect to Notion in Settings to sync."
    : projects.length === 0 ? "Add a project to start syncing."
    : snapshot.storage === "unavailable" ? "Sync unavailable because storage is unavailable."
    : snapshot.background === "unableToStart" ? "Open Settings to restore background work."
    : syncPending ? "A sync request is already pending."
    : projectActionPending ? "A project action is already pending."
    : projects.every(project => project.activity === "syncing" || project.activity === "queued") ? "All projects are already synchronizing."
    : projects.every(project => project.projectPaused || project.condition === "pausedProject") ? projectPausedSyncReason
    : !projects.some(canManuallySyncProject) ? "No projects are currently available to sync."
    : undefined;
  const background = backgroundPresentation[snapshot.background];

  return (
    <MainWindowShell
      className="dn-dashboard-shell"
      surface="Dashboard"
      actions={
        <>
          <GlobalSyncControl snapshot={schedule.snapshot} refresh={schedule.refresh} onOpenSettings={() => onIntent({ type: "openSettings" })} />
          <Button onClick={() => onIntent({ type: "addProject" })}>Add Project</Button>
          <SyncAction
            label="Sync All"
            disabled={!canManuallySyncDashboard(snapshot) || Boolean(syncAllReason)}
            unavailableReason={syncAllReason}
            pending={pending.has(":syncAll")}
            onSync={() => onIntent({ type: "syncAll" })}
          />
          <IconButton label="Settings" onClick={() => onIntent({ type: "openSettings" })}>
            <span aria-hidden="true">⚙</span>
          </IconButton>
        </>
      }
    >

      <section className="dn-dashboard-summary" aria-label="Connection and background summary">
        <div className="dn-dashboard-summary__items">
          <StatusBadge tone={snapshot.connection === "connected" ? "success" : "error"}>
            {snapshot.connection === "connected" ? "Connected" : "Disconnected"}
          </StatusBadge>
          <span>Background</span>
          <StatusBadge tone={background.tone}>{background.label}</StatusBadge>
          <span>
            {projects.length} {projects.length === 1 ? "project" : "projects"} configured
          </span>
          <span>{snapshot.storage === "available" ? "Storage Available" : "Storage Unavailable"}</span>
        </div>

      </section>

      <main className="dn-dashboard-content dn-page-reveal">
        <ActionFeedback feedback={feedback ?? null} />
        {snapshot.storage === "unavailable" && projects.length === 0 ? (
          <Callout
            title="Storage Unavailable"
            action={
              <Button size="compact" onClick={() => onIntent({ type: "openSettings" })}>
                Open Settings
              </Button>
            }
          >
            The configured storage location is unavailable. Existing project information is
            retained.
          </Callout>
        ) : null}

        {projects.length === 0 ? (
          <Panel className="dn-dashboard-empty">
            <h1 className="dn-type-title-medium">No projects yet</h1>
            <p>Add a Notion project when you are ready to create a local mirror.</p>
            <Button variant="primary" onClick={() => onIntent({ type: "addProject" })}>
              Add Project
            </Button>
          </Panel>
        ) : (
          <section className="dn-dashboard-projects" aria-label="Projects">
            {projects.map((project) => (
              <ProjectCard schedule={schedule.snapshot?.projects?.find((row) => row.projectKey === project.key)} key={project.key} project={project} pending={pending} globalAutoSyncPaused={snapshot.background === "paused"} onIntent={onIntent} />
            ))}
          </section>
        )}
      </main>
    </MainWindowShell>
  );
}
