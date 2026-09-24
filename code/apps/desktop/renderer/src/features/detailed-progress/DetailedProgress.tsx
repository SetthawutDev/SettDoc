import { Button, Callout, Panel, ProgressBlock, StatusBadge } from "../../components";
import type { StatusTone } from "../../components";
import type {
  DetailedProgressIntent,
  DetailedProgressSnapshot,
} from "./detailed-progress.types";
import "./detailed-progress.css";

const modeLabels = {
  incremental: "Incremental",
  refreshHierarchy: "Refresh hierarchy",
  full: "Full",
} as const;

const outcomePresentation = {
  success: { label: "Success", tone: "success" },
  partialSuccess: { label: "Partial Success", tone: "attention" },
  failed: { label: "Failed", tone: "error" },
} as const satisfies Record<string, { label: string; tone: StatusTone }>;

function getRunStatus(snapshot: DetailedProgressSnapshot): {
  label: string;
  tone: StatusTone;
} {
  if (snapshot.activity === "queued") return { label: "Queued", tone: "neutral" };
  if (snapshot.activity === "syncing") return { label: "Syncing", tone: "active" };
  if (snapshot.activity === "canceling") return { label: "Canceling…", tone: "attention" };
  if (snapshot.latestRun) return outcomePresentation[snapshot.latestRun.outcome];
  return { label: "Stopped", tone: "neutral" };
}

function ConditionCallout({ condition }: Pick<DetailedProgressSnapshot, "condition">) {
  if (condition === "offline") {
    return (
      <Callout title="Offline" tone="attention">
        DocNest will continue when a connection is available.
      </Callout>
    );
  }

  if (condition === "storageUnavailable") {
    return (
      <Callout title="Storage Unavailable" tone="error">
        The local project folder is not currently available.
      </Callout>
    );
  }

  return null;
}

export interface DetailedProgressProps {
  snapshot: DetailedProgressSnapshot;
  onClose: () => void;
  onIntent: (intent: DetailedProgressIntent) => void;
}

export function DetailedProgress({ snapshot, onClose, onIntent }: DetailedProgressProps) {
  const status = getRunStatus(snapshot);
  const isActive = snapshot.activity !== "idle";
  const canCancel = Boolean(snapshot.cancelable) &&
    (snapshot.activity === "queued" || snapshot.activity === "syncing");
  const finalCounts = snapshot.latestRun?.counts;

  return (
    <main className="dn-detailed-progress" data-theme="dark">
      <section className="dn-detailed-progress__window" aria-labelledby="progress-title">
        <header className="dn-detailed-progress__header">
          <div>
            <p className="dn-detailed-progress__eyebrow">Detailed progress</p>
            <h1 className="dn-type-title-large" id="progress-title">
              {snapshot.projectName}
            </h1>
          </div>
          <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
        </header>

        <dl className="dn-detailed-progress__metadata">
          <div>
            <dt>Requested mode</dt>
            <dd>{modeLabels[snapshot.requestedMode]}</dd>
          </div>
          <div>
            <dt>Elapsed</dt>
            <dd>{snapshot.elapsedTime}</dd>
          </div>
        </dl>

        <ConditionCallout condition={snapshot.condition} />

        <Panel className="dn-detailed-progress__panel" title="Synchronization">
          <ProgressBlock
            label="Project progress"
            progress={snapshot.progress ?? { kind: "indeterminate" }}
            stage={
              snapshot.activity === "queued"
                ? "Waiting to start"
                : snapshot.activity === "canceling"
                  ? "Canceling…"
                  : snapshot.progress?.stage
            }
          />

          {finalCounts ? (
            <dl className="dn-detailed-progress__counts" aria-label="Final page counts">
              <div>
                <dt>Successful</dt>
                <dd>{finalCounts.successful}</dd>
              </div>
              <div>
                <dt>Skipped</dt>
                <dd>{finalCounts.skipped}</dd>
              </div>
              <div>
                <dt>Failed</dt>
                <dd>{finalCounts.failed}</dd>
              </div>
            </dl>
          ) : null}

          {snapshot.latestRun?.explanation ? (
            <p className="dn-detailed-progress__summary">
              {snapshot.latestRun.explanation}
            </p>
          ) : null}
        </Panel>

        <footer className="dn-detailed-progress__footer">
          {isActive ? (
            <Button
              disabled={!canCancel}
              variant="destructive"
              onClick={() => onIntent({ type: "cancelRun" })}
            >
              {snapshot.activity === "canceling" ? "Canceling…" : "Cancel"}
            </Button>
          ) : (
            <>
              {snapshot.latestRun?.outcome === "failed" &&
              snapshot.latestRun.retryAvailable ? (
                <Button variant="primary" onClick={() => onIntent({ type: "retryRun" })}>
                  Retry
                </Button>
              ) : null}
              <Button onClick={onClose}>Close</Button>
            </>
          )}
        </footer>
      </section>
    </main>
  );
}
