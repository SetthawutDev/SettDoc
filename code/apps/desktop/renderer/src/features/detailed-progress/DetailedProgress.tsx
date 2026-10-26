import { SyncIssues } from "../../components/SyncIssues";
import type { ActionFeedbackState } from "../../components";
import { useEffect, useRef } from "react";
import { ActionFeedback } from "../../components";
import { Button, Callout, ProgressBlock, StatusBadge } from "../../components";
import type { StatusTone } from "../../components";
import type {
  DetailedProgressIntent,
  DetailedProgressSnapshot,
} from "./detailed-progress.types";
import "./detailed-progress.css";


const outcomePresentation = {
  success: { label: "Synced", tone: "success" },
  partialSuccess: { label: "Attention", tone: "attention" },
  failed: { label: "Failed", tone: "error" },
  canceled: { label: "Canceled", tone: "neutral" },
} as const satisfies Record<string, { label: string; tone: StatusTone }>;

function getRunStatus(snapshot: DetailedProgressSnapshot): {
  label: string;
  tone: StatusTone;
} {
  if (snapshot.activity === "queued") return { label: "Queued", tone: "neutral" };
  if (snapshot.activity === "syncing") return { label: "Syncing", tone: "active" };
  if (snapshot.activity === "canceling") return { label: "Canceling…", tone: "attention" };
  if (snapshot.condition === "storageUnavailable") return { label: "Storage Unavailable", tone: "attention" };
  if (snapshot.condition === "offline") return { label: "Disconnected", tone: "attention" };
  if (snapshot.condition === "pausedGlobally" || snapshot.condition === "pausedProject") return { label: "Paused", tone: "neutral" };
  if (snapshot.latestRun) return outcomePresentation[snapshot.latestRun.outcome];
  return { label: "Not Synced", tone: "neutral" };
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
  pending?: boolean;
  feedback?: ActionFeedbackState | null;
  snapshot: DetailedProgressSnapshot;
  onClose: () => void;
  onIntent: (intent: DetailedProgressIntent) => void;
}

export function DetailedProgress({ pending = false, feedback, snapshot, onClose, onIntent }: DetailedProgressProps) {
  const rootRef = useRef<HTMLElement>(null);
  useEffect(() => { rootRef.current?.focus(); }, []);
  const status = getRunStatus(snapshot);
  const isActive = snapshot.activity !== "idle";
  const canCancel = Boolean(snapshot.cancelable) &&
    (snapshot.activity === "queued" || snapshot.activity === "syncing");
  const finalCounts = !isActive ? snapshot.latestRun?.counts : undefined;

  return (
    <main ref={rootRef} className="dn-detailed-progress" tabIndex={-1} onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); onClose(); } }}>
      <section className="dn-detailed-progress__window" aria-labelledby="progress-title">
        <header className="dn-detailed-progress__titlebar">
          <p className="dn-detailed-progress__window-title">
            Detailed Progress
          </p>

        </header>

        <div className="dn-detailed-progress__content">
        <ActionFeedback feedback={feedback ?? null} />
          <section className="dn-detailed-progress__identity">
            <span className="dn-detailed-progress__project-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24"><path d="M3.75 7.5h6l1.5 1.75h9v8.5a2 2 0 0 1-2 2H5.75a2 2 0 0 1-2-2V7.5Z" /><path d="M3.75 8V6.25a2 2 0 0 1 2-2h3.5l1.5 1.75h7.5a2 2 0 0 1 2 2v1.25" /></svg>
            </span>
            <div className="dn-detailed-progress__identity-copy">
              <h1 id="progress-title">{snapshot.projectName}</h1>
              <p>Detailed progress</p>
            </div>
            <div className="dn-detailed-progress__badges">
              <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
            </div>
          </section>

          <ConditionCallout condition={snapshot.condition} />

          {(isActive || snapshot.progress) && <section className="dn-detailed-progress__progress" aria-label="Synchronization">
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
          </section>}

          <dl className="dn-detailed-progress__stats">
            <div>
              <dt>Elapsed time</dt>
              <dd>{snapshot.elapsedTime}</dd>
            </div>
          {finalCounts ? (
              <div className="dn-detailed-progress__final-counts" aria-label="Final page counts">
                <dt>Final page counts</dt>
                <dd>
                  <span><strong>{finalCounts.successful}</strong> successful</span>
                  <span><strong>{finalCounts.skipped}</strong> skipped</span>
                  <span><strong>{finalCounts.failed}</strong> failed</span>
                </dd>
              </div>
            ) : null}
          </dl>

          {!isActive && !snapshot.latestRun ? <p>No previous sync. Start a sync from the project or Dashboard.</p> : null}

          {!isActive ? <SyncIssues run={snapshot.latestRun} /> : null}
          {!isActive && snapshot.latestRun?.explanation ? (
            <p className="dn-detailed-progress__summary">
              {snapshot.latestRun.explanation}
            </p>
          ) : null}

          {isActive ? (
            <div className="dn-detailed-progress__safety-note">
              <span aria-hidden="true">✓</span>
              <p>Canceling stops at a safe boundary and retains synced files.</p>
            </div>
          ) : null}
        </div>

        <footer className="dn-detailed-progress__footer">
          {isActive ? (
            <>
              <Button
                disabled={!canCancel || pending}
                variant="destructive"
                onClick={() => onIntent({ type: "cancelRun" })}
              >
                {snapshot.activity === "canceling" ? "Canceling…" : "Cancel"}
              </Button>
              <span>Closing will not interrupt sync</span>
              <Button onClick={onClose}>Close</Button>
            </>
          ) : (
            <div className="dn-detailed-progress__terminal-actions">
              {snapshot.latestRun?.outcome !== "success" &&
              snapshot.latestRun?.retryAvailable ? (
                <Button disabled={pending || snapshot.condition !== "normal"} variant="primary" onClick={() => onIntent({ type: "retryRun" })}>
                  Retry
                </Button>
              ) : null}
              <Button onClick={onClose}>Close</Button>
            </div>
          )}
        </footer>
      </section>
    </main>
  );
}
