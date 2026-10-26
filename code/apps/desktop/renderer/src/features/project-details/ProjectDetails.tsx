import { SyncIssues } from "../../components/SyncIssues";
import type { ActionFeedbackState } from "../../components";
import { interactionKey } from "../../services";
import {
  ActionFeedback,
  Button,
  Callout,
  MainWindowShell,
  Panel,
  PathRow,
  ProgressBlock,
  StatusBadge,
  SyncAction,
  type StatusTone,
} from "../../components";
import { ProjectTree } from "./ProjectTree";
import type {
  ProjectCondition,
  ProjectDetailsIntent,
  ProjectDetailsSnapshot,
  RunOutcome,
} from "./project-details.types";
import "./project-details.css";

interface StatusPresentation {
  label: string;
  tone: StatusTone;
}

const outcomePresentation: Record<RunOutcome, StatusPresentation> = {
  success: { label: "Synced", tone: "success" },
  partialSuccess: { label: "Attention", tone: "attention" },
  failed: { label: "Failed", tone: "error" },
  canceled: { label: "Canceled", tone: "neutral" },
};

const conditionPresentation: Record<Exclude<ProjectCondition, "normal">, StatusPresentation> = {
  pausedProject: { label: "Paused", tone: "neutral" },
  pausedGlobally: { label: "Paused", tone: "neutral" },
  offline: { label: "Disconnected", tone: "attention" },
  storageUnavailable: { label: "Storage Unavailable", tone: "attention" },
};

function currentStatus(snapshot: ProjectDetailsSnapshot): StatusPresentation {
  if (snapshot.condition !== "normal") {
    return conditionPresentation[snapshot.condition];
  }

  if (snapshot.activity === "queued") {
    return { label: "Queued", tone: "active" };
  }
  if (snapshot.activity === "syncing") {
    return { label: "Syncing", tone: "active" };
  }
  if (snapshot.activity === "canceling") {
    return { label: "Canceling…", tone: "active" };
  }

  return snapshot.latestRun
    ? outcomePresentation[snapshot.latestRun.outcome]
    : { label: "Not Synced", tone: "neutral" };
}

function ProjectAttention({
  snapshot,
}: {
  snapshot: ProjectDetailsSnapshot;
}) {
  if (snapshot.condition === "storageUnavailable") {
    return (
      <Callout title="Storage Unavailable">
        Reconnect the configured volume to continue. The last valid path and local hierarchy are
        retained.
      </Callout>
    );
  }

  if (snapshot.condition === "offline") {
    return (
      <Callout title="Offline">
        Synchronization will be available when the connection returns. Existing local files remain
        accessible.
      </Callout>
    );
  }


  return <SyncIssues run={snapshot.latestRun} />;
}

function LatestRunPanel({ snapshot }: { snapshot: ProjectDetailsSnapshot }) {
  if (!snapshot.latestRun) {
    return (
      <Panel title="Latest synchronization">
        <p className="dn-project-details__muted">No completed synchronization yet.</p>
      </Panel>
    );
  }

  const presentation = outcomePresentation[snapshot.latestRun.outcome];
  const { counts } = snapshot.latestRun;

  return (
    <Panel
      title="Latest synchronization"
      actions={<StatusBadge tone={presentation.tone}>{presentation.label}</StatusBadge>}
    >
      <p className="dn-project-details__run-time">{snapshot.latestRun.when}</p>
      <dl className="dn-project-details__counts">
        <div>
          <dt>Successful</dt>
          <dd>{counts.successful}</dd>
        </div>
        <div>
          <dt>Skipped</dt>
          <dd>{counts.skipped}</dd>
        </div>
        <div>
          <dt>Failed</dt>
          <dd>{counts.failed}</dd>
        </div>
      </dl>
    </Panel>
  );
}

export interface ProjectDetailsProps {
  feedback?: ActionFeedbackState | null;
  pending?: ReadonlySet<string>;
  snapshot: ProjectDetailsSnapshot;
  onBack: () => void;
  onIntent: (intent: ProjectDetailsIntent) => void;
}

export function ProjectDetails({ pending = new Set(), feedback, snapshot, onBack, onIntent }: ProjectDetailsProps) {
  const status = currentStatus(snapshot);
  const isActive = snapshot.activity === "queued" || snapshot.activity === "syncing";
  const isCanceling = snapshot.activity === "canceling";
  const busy = (type: string) => pending.has(interactionKey({ type }));
  const syncUnavailable =
    busy("syncProject") || busy("retryProject") ||
    isActive ||
    isCanceling ||
    snapshot.condition === "pausedProject" ||
    snapshot.condition === "pausedGlobally" ||
    snapshot.condition === "offline" ||
    snapshot.condition === "storageUnavailable";

  return (
    <MainWindowShell
      className="dn-project-details-shell"
      surface={snapshot.title}
      navigation={
        <Button size="compact" variant="utility" onClick={onBack}>
          ← Back
        </Button>
      }
      actions={
        <>
          {snapshot.condition === "pausedProject" ? (
            <Button disabled={busy("resumeProject")} onClick={() => onIntent({ type: "resumeProject" })}>{busy("resumeProject") ? "Resuming…" : "Resume"}</Button>
          ) : snapshot.condition !== "pausedGlobally" && !isCanceling ? (
            <Button disabled={busy("pauseProject")} onClick={() => onIntent({ type: "pauseProject" })}>{busy("pauseProject") ? "Pausing…" : "Pause"}</Button>
          ) : null}
          <SyncAction
            label="Sync"
            disabled={syncUnavailable}
            pending={busy("syncProject")}
            unavailableReason={syncUnavailable ? `Sync unavailable: ${isActive || isCanceling ? "a sync is already active" : snapshot.condition === "pausedProject" ? "the project is paused" : snapshot.condition === "pausedGlobally" ? "automatic work is paused in Settings" : snapshot.condition === "offline" ? "the connection is offline" : snapshot.condition === "storageUnavailable" ? "storage is unavailable" : "a request is pending"}.` : undefined}
            onSync={() => onIntent({ type: "syncProject" })}
          />
        </>
      }
    >
      <main className="dn-project-details-content">
        <ActionFeedback feedback={feedback ?? null} />
        <Panel className="dn-project-details-identity">
          <div className="dn-project-details-identity__heading">
            <div>
              <p className="dn-project-details__eyebrow">Project</p>
              <h1 className="dn-type-title-large">{snapshot.title}</h1>
            </div>
            <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
          </div>
          <div className="dn-project-details__source">
            <span>Notion root URL</span>
            <code className="dn-type-data">{snapshot.notionRootUrl}</code>
          </div>
          <PathRow
            label={`${snapshot.title} local path`}
            path={snapshot.localPath}
            copyPending={busy("copyPath")}
            openDisabled={busy("openFolder") || snapshot.condition === "storageUnavailable" || snapshot.localPath === "Not configured"}
            onCopy={snapshot.localPath === "Not configured" ? undefined : () => onIntent({ type: "copyPath" })}
            onOpen={() => onIntent({ type: "openFolder" })}
          />
        </Panel>

        <ProjectAttention snapshot={snapshot} />
        {snapshot.activity === "idle" && snapshot.latestRun?.retryAvailable ? (
          <Button disabled={syncUnavailable || busy("retryProject")} onClick={() => onIntent({ type: "retryProject" })}>Retry</Button>
        ) : null}


        <div className="dn-project-details-layout">
          <Panel className="dn-project-details-tree-panel" title="Local mirror">
            <ProjectTree
              nodes={snapshot.tree}
              pending={pending}
              onReveal={(nodeKey) => onIntent({ type: "revealFile", nodeKey })}
            />
          </Panel>

          <aside className="dn-project-details-sidebar" aria-label="Synchronization details">
            {(snapshot.activity === "syncing" || snapshot.activity === "canceling") &&
            snapshot.progress ? (
              <Panel title="Current synchronization">
                <ProgressBlock
                  label="Project progress"
                  progress={
                    snapshot.progress.kind === "determinate"
                      ? {
                          kind: "determinate",
                          completed: snapshot.progress.completed,
                          total: snapshot.progress.total,
                        }
                      : { kind: "indeterminate" }
                  }
                  stage={
                    snapshot.activity === "canceling"
                      ? "Canceling…"
                      : snapshot.progress.stage
                  }
                />
                <div className="dn-project-details__active-actions">
                  <Button size="compact" onClick={() => onIntent({ type: "viewProgress" })}>
                    View Progress
                  </Button>
                  {snapshot.activity === "syncing" && snapshot.cancelable ? (
                    <Button
                      size="compact"
                      variant="destructive"
                      disabled={busy("cancelRun")}
                      onClick={() => onIntent({ type: "cancelRun" })}
                    >
                      Cancel
                    </Button>
                  ) : snapshot.activity === "canceling" ? (
                    <Button disabled size="compact">
                      Canceling…
                    </Button>
                  ) : null}
                </div>
              </Panel>
            ) : isActive ? (
              <Panel title="Current synchronization">
                <p className="dn-project-details__muted">Queued for synchronization.</p>
                <div className="dn-project-details__active-actions">
                  <Button size="compact" onClick={() => onIntent({ type: "viewProgress" })}>
                    View Progress
                  </Button>
                  {snapshot.cancelable ? (
                    <Button
                      size="compact"
                      variant="destructive"
                      disabled={busy("cancelRun")}
                      onClick={() => onIntent({ type: "cancelRun" })}
                    >
                      Cancel
                    </Button>
                  ) : null}
                </div>
              </Panel>
            ) : isCanceling ? (
              <Panel title="Current synchronization">
                <p className="dn-project-details__muted">Canceling…</p>
                <Button disabled size="compact">
                  Canceling…
                </Button>
              </Panel>
            ) : null}

            <LatestRunPanel snapshot={snapshot} />

            <Panel className="dn-project-details-danger" title="Remove project">
              <p>
                Stop managing this project in DocNest. Confirmation happens before removal.
              </p>
              <Button variant="destructive" onClick={() => onIntent({ type: "removeProject" })}>
                Remove Project…
              </Button>
            </Panel>
          </aside>
        </div>
      </main>
    </MainWindowShell>
  );
}
