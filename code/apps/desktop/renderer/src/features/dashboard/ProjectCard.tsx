import { interactionKey } from "../../services";
import {
  Button,
  Callout,
  Panel,
  PathRow,
  ProgressBlock,
  StatusBadge,
  SyncAction,
  type StatusTone,
} from "../../components";
import type {
  DashboardIntent,
  DashboardProject,
  ProjectCondition,
  RunOutcome,
} from "./dashboard.types";

interface StatusPresentation {
  label: string;
  tone: StatusTone;
}

const outcomePresentation: Record<RunOutcome, StatusPresentation> = {
  success: { label: "Success", tone: "success" },
  partialSuccess: { label: "Partial Success", tone: "attention" },
  failed: { label: "Failed", tone: "error" },
};

const conditionPresentation: Record<Exclude<ProjectCondition, "normal">, StatusPresentation> = {
  pausedProject: { label: "Paused", tone: "neutral" },
  pausedGlobally: { label: "Paused", tone: "neutral" },
  conflict: { label: "Conflict needs attention", tone: "attention" },
  offline: { label: "Offline", tone: "attention" },
  storageUnavailable: { label: "Storage Unavailable", tone: "attention" },
};

function currentStatus(project: DashboardProject): StatusPresentation {
  if (project.condition !== "normal") {
    return conditionPresentation[project.condition];
  }

  if (project.activity === "queued") {
    return { label: "Queued", tone: "active" };
  }

  if (project.activity === "syncing") {
    return { label: "Syncing", tone: "active" };
  }

  if (project.activity === "canceling") {
    return { label: "Canceling…", tone: "active" };
  }

  return project.latestRun
    ? outcomePresentation[project.latestRun.outcome]
    : { label: "Not synced yet", tone: "neutral" };
}

function Attention({
  project,
  onIntent,
}: {
  project: DashboardProject;
  onIntent: (intent: DashboardIntent) => void;
}) {
  if (project.condition === "storageUnavailable") {
    return (
      <Callout
        title="Storage Unavailable"
        action={
          <Button size="compact" onClick={() => onIntent({ type: "openSettings" })}>
            Open Settings
          </Button>
        }
      >
        Reconnect the configured volume to resume synchronization. The last known path is
        retained.
      </Callout>
    );
  }

  if (project.condition === "offline") {
    return (
      <Callout
        title="Offline"
        action={
          <Button size="compact" onClick={() => onIntent({ type: "openSettings" })}>
            Open Settings
          </Button>
        }
      >
        Synchronization will resume when the connection is available. Local files remain
        accessible.
      </Callout>
    );
  }

  if (project.condition === "conflict") {
    return (
      <Callout
        title="Conflict needs attention"
        action={
          <Button
            size="compact"
            onClick={() => onIntent({ type: "reviewConflict", projectKey: project.key })}
          >
            Review Conflict
          </Button>
        }
      >
        The current local file is preserved until you choose how to continue.
      </Callout>
    );
  }

  if (project.latestRun?.outcome === "partialSuccess" && project.latestRun.explanation) {
    return <Callout title="Some pages need attention">{project.latestRun.explanation}</Callout>;
  }

  if (project.latestRun?.outcome === "failed" && project.latestRun.explanation) {
    return (
      <Callout title="Synchronization failed" tone="error">
        {project.latestRun.explanation}
      </Callout>
    );
  }

  return null;
}

function LatestRunSummary({ project }: { project: DashboardProject }) {
  if (!project.latestRun) {
    return <span className="dn-dashboard-card__summary">No previous sync</span>;
  }

  const { counts, outcome, when } = project.latestRun;
  const label = outcomePresentation[outcome].label;

  return (
    <span className="dn-dashboard-card__summary">
      Last sync: {when} · {label} · {counts.successful} successful, {counts.skipped} skipped,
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
  const status = currentStatus(project);
  const isActive = project.activity === "queued" || project.activity === "syncing";
  const isCanceling = project.activity === "canceling";
  const syncUnavailable =
    busy("syncProject") || pending.has(":syncAll") ||
    isActive ||
    isCanceling ||
    project.condition === "storageUnavailable" ||
    project.condition === "offline" ||
    project.condition === "conflict" ||
    project.condition === "pausedGlobally";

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
      actions={<StatusBadge tone={status.tone}>{status.label}</StatusBadge>}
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
        {project.latestRun?.retryAvailable && syncUnavailable ? <span>Retry unavailable while a sync request is pending or the project needs attention. Check the project status above.</span> : null}
        <div className="dn-dashboard-card__actions">
          {project.condition === "pausedProject" ? (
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
          ) : (
            <SyncAction
              disabled={syncUnavailable}
              pending={busy("syncProject")}
              unavailableReason={syncUnavailable ? `Sync unavailable: ${isActive || isCanceling ? "a sync is already active" : project.condition === "pausedGlobally" ? "automatic work is paused in Settings" : project.condition === "conflict" ? "resolve the local conflict first" : project.condition === "offline" ? "the connection is offline" : project.condition === "storageUnavailable" ? "storage is unavailable" : "a request is pending"}.` : undefined}
              label="Sync"
              onSync={(mode) =>
                onIntent({ type: "syncProject", projectKey: project.key, mode })
              }
            />
          )}
        </div>
      </div>
    </Panel>
  );
}
