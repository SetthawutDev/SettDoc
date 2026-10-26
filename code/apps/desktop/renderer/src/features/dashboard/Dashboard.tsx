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
  onIntent: (intent: DashboardIntent) => void;
}

export function Dashboard({ pending = new Set(), feedback, snapshot, onIntent }: DashboardProps) {
  const projects = [...snapshot.projects].sort((left, right) =>
    left.title.localeCompare(right.title),
  );
  const syncPending = pending.has(":syncAll") || [...pending].some((key) => key.endsWith(":sync"));
  const background = backgroundPresentation[snapshot.background];

  return (
    <MainWindowShell
      className="dn-dashboard-shell"
      surface="Dashboard"
      actions={
        <>
          <Button onClick={() => onIntent({ type: "addProject" })}>Add Project</Button>
          <SyncAction
            label="Sync All"
            disabled={projects.length === 0 || snapshot.background !== "running" || snapshot.storage === "unavailable" || snapshot.connection === "disconnected" || syncPending}
            unavailableReason={projects.length === 0 ? "Add a project to sync." : snapshot.storage === "unavailable" ? "Sync unavailable because storage is unavailable." : snapshot.connection === "disconnected" ? "Connect to Notion in Settings to sync." : snapshot.background === "unableToStart" ? "Open Settings to restore background work." : snapshot.background === "paused" ? "Resume automatic work in Settings to sync." : syncPending ? "A sync request is already pending." : undefined}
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
        {snapshot.connection === "disconnected" || snapshot.background === "unableToStart" ? (
          <Button size="compact" onClick={() => onIntent({ type: "openSettings" })}>
            Open Settings
          </Button>
        ) : null}
      </section>

      <main className="dn-dashboard-content">
        <ActionFeedback feedback={feedback ?? null} />
        {snapshot.storage === "unavailable" ? (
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
              <ProjectCard key={project.key} project={project} pending={pending} onIntent={onIntent} />
            ))}
          </section>
        )}
      </main>
    </MainWindowShell>
  );
}
