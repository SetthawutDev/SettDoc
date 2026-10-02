import {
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
    : { label: "Not synced yet", tone: "neutral" };
}

function ProjectAttention({
  onIntent,
  snapshot,
}: {
  snapshot: ProjectDetailsSnapshot;
  onIntent: (intent: ProjectDetailsIntent) => void;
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

  if (snapshot.condition === "conflict") {
    return (
      <Callout
        title="Conflict needs attention"
        action={
          <Button size="compact" onClick={() => onIntent({ type: "reviewConflict" })}>
            Review Conflict
          </Button>
        }
      >
        The current local file is preserved until you choose how to continue.
      </Callout>
    );
  }

  if (snapshot.latestRun?.outcome === "partialSuccess" && snapshot.latestRun.explanation) {
    return <Callout title="Some pages need attention">{snapshot.latestRun.explanation}</Callout>;
  }

  if (snapshot.latestRun?.outcome === "failed" && snapshot.latestRun.explanation) {
    return (
      <Callout
        title="Synchronization failed"
        tone="error"
        action={
          snapshot.latestRun.retryAvailable ? (
            <Button size="compact" onClick={() => onIntent({ type: "retryProject" })}>
              Retry
            </Button>
          ) : undefined
        }
      >
        {snapshot.latestRun.explanation}
      </Callout>
    );
  }

  return null;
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
  snapshot: ProjectDetailsSnapshot;
  onBack: () => void;
  onIntent: (intent: ProjectDetailsIntent) => void;
}

export function ProjectDetails({ snapshot, onBack, onIntent }: ProjectDetailsProps) {
  const status = currentStatus(snapshot);
  const isActive = snapshot.activity === "queued" || snapshot.activity === "syncing";
  const isCanceling = snapshot.activity === "canceling";
  const syncUnavailable =
    isActive ||
    isCanceling ||
    snapshot.condition === "pausedGlobally" ||
    snapshot.condition === "conflict" ||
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
            <Button onClick={() => onIntent({ type: "resumeProject" })}>Resume</Button>
          ) : snapshot.condition !== "pausedGlobally" && !isCanceling ? (
            <Button onClick={() => onIntent({ type: "pauseProject" })}>Pause</Button>
          ) : null}
          <SyncAction
            label="Sync"
            disabled={syncUnavailable}
            onSync={(mode) => onIntent({ type: "syncProject", mode })}
          />
        </>
      }
    >
      <main className="dn-project-details-content">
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
            onCopy={() => onIntent({ type: "copyPath" })}
            onOpen={() => onIntent({ type: "openFolder" })}
          />
        </Panel>

        <ProjectAttention snapshot={snapshot} onIntent={onIntent} />

        <div className="dn-project-details-layout">
          <Panel className="dn-project-details-tree-panel" title="Local mirror">
            <ProjectTree
              nodes={snapshot.tree}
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
