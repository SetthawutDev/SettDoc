import { syncModeLabel } from "../projects/sync-mode";
import { ProjectSyncStatus, presentRunOutcome } from "../projects";
import { SyncRecovery } from "../../components/SyncIssues";
import { interactionKey } from "../../services";
import {
  Button,
  Panel,
  PathRow,
  ProgressBlock,
  SyncAction,
} from "../../components";
import type {
  DashboardIntent,
  DashboardProject,
} from "./dashboard.types";

function Attention({
  project,
  onIntent,
}: {
  project: DashboardProject;
  onIntent: (intent: DashboardIntent) => void;
}) {
  return <SyncRecovery condition={project.condition} run={project.latestRun} maintenance={project.maintenance} compact
    onOpenSettings={() => onIntent({ type: "openSettings" })}
    onOpenFolder={() => onIntent({ type: "openFolder", projectKey: project.key })} />;
}

function LatestRunSummary({ project }: { project: DashboardProject }) {
  if (!project.latestRun) {
    return <span className="dn-dashboard-card__summary">No previous sync</span>;
  }

  const { counts, when } = project.latestRun;
  const label = presentRunOutcome(project.latestRun).label;

  return (
    <span className="dn-dashboard-card__summary">
      Last sync: {when} · {label} · {syncModeLabel(project.latestRun.mode) ? `${syncModeLabel(project.latestRun.mode)} · ` : ""} {counts.successful} successful, {counts.skipped} skipped,
      {" "}
      {counts.failed} failed
    </span>
  );
}

export function ProjectCard({
  pending = new Set(),
  project,
  onIntent,
}: {
  pending?: ReadonlySet<string>;
  project: DashboardProject;
  onIntent: (intent: DashboardIntent) => void;
}) {
  const busy = (type: string) => pending.has(interactionKey({ type, projectKey: project.key }));
  const isActive = project.activity === "queued" || project.activity === "syncing";
  const isCanceling = project.activity === "canceling";
  const syncUnavailable =
    busy("syncProject") || busy("retryProject") || busy("pauseProject") || busy("resumeProject") || pending.has(":syncAll") ||
    isActive ||
    isCanceling ||
    project.condition === "storageUnavailable" ||
    project.condition === "offline" ||
    project.condition === "pausedProject" ||
    Boolean(project.projectPaused);

  return (
    <Panel
      className="dn-dashboard-card"
      title={
        <button
          className="dn-dashboard-card__title"
          type="button"
          onClick={() => onIntent({ type: "openProject", projectKey: project.key })}
        >
          {project.title}
        </button>
      }
      actions={<ProjectSyncStatus snapshot={project} />}
    >
      {(project.activity === "syncing" || project.activity === "canceling") &&
      project.progress ? (
        <ProgressBlock
          label="Project progress"
          progress={
            project.progress.kind === "determinate"
              ? {
                  kind: "determinate",
                  completed: project.progress.completed,
                  total: project.progress.total,
                }
              : { kind: "indeterminate" }
          }
          stage={
            project.activity === "canceling"
              ? "Canceling…"
              : project.progress.stage
          }
        />
      ) : null}

      <Attention project={project} onIntent={onIntent} />

      <PathRow
        label={`${project.title} local path`}
        path={project.localPath}
        copyPending={busy("copyPath")}
        openDisabled={busy("openFolder") || project.condition === "storageUnavailable" || project.localPath === "Not configured"}
        onCopy={project.localPath === "Not configured" ? undefined : () => onIntent({ type: "copyPath", projectKey: project.key })}
        onOpen={() => onIntent({ type: "openFolder", projectKey: project.key })}
      />

      <div className="dn-dashboard-card__footer">
        <LatestRunSummary project={project} />
        {project.latestRun?.retryAvailable && syncUnavailable ? <span>{project.projectPaused || project.condition === "pausedProject"
          ? "Resume this project before retrying." : isActive || isCanceling ? "Wait for the active sync to finish before retrying."
          : project.condition === "offline" ? "Reconnect Notion in Settings before retrying." : project.condition === "storageUnavailable"
          ? "Restore access to the storage location before retrying." : "Wait for the pending request to finish before retrying."}</span> : null}
        <div className="dn-dashboard-card__actions">
          {project.projectPaused || project.condition === "pausedProject" ? (
            <Button
              size="compact"
              disabled={busy("resumeProject")}
              onClick={() => onIntent({ type: "resumeProject", projectKey: project.key })}
            >
              Resume
            </Button>
          ) : project.condition !== "pausedGlobally" && !isCanceling ? (
            <Button
              size="compact"
              disabled={busy("pauseProject")}
              onClick={() => onIntent({ type: "pauseProject", projectKey: project.key })}
            >
              Pause
            </Button>
          ) : null}

          <Button
            size="compact"
            onClick={() => onIntent({ type: "openProject", projectKey: project.key })}
          >
            View Details
          </Button>

          {isActive ? (
            <Button
              size="compact"
              onClick={() => onIntent({ type: "viewProgress", projectKey: project.key })}
            >
              View Progress
            </Button>
          ) : null}

          {isActive && project.cancelable ? (
            <Button
              size="compact"
              variant="destructive"
              disabled={busy("cancelRun")}
              onClick={() => onIntent({ type: "cancelRun", projectKey: project.key })}
            >
              Cancel
            </Button>
          ) : isCanceling ? (
            <Button disabled size="compact">
              Canceling…
            </Button>
          ) : project.latestRun?.retryAvailable ? (
            <Button
              size="compact"
              disabled={syncUnavailable}
              onClick={() => onIntent({ type: "retryProject", projectKey: project.key })}
            >
              Retry
            </Button>
          ) : null}
          <SyncAction
            disabled={syncUnavailable}
            pending={busy("syncProject")}
            unavailableReason={syncUnavailable ? `Sync unavailable: ${isActive || isCanceling ? "a sync is already active" : project.condition === "pausedProject" || project.projectPaused ? "the project is paused" : project.condition === "offline" ? "the connection is offline" : project.condition === "storageUnavailable" ? "storage is unavailable" : "a request is pending"}.` : undefined}
            label="Sync"
            onSync={(mode) =>
              onIntent({ type: "syncProject", projectKey: project.key, ...(mode ? { mode } : {}) })
            }
          />
        </div>
      </div>
    </Panel>
  );
}
