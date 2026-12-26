/*
 * Purpose: Presents detailed progress behavior and translates user interaction through the renderer's typed service boundary.
 * Used by:
 *   - apps/desktop/renderer/src/components/page-reveal.test.tsx
 *   - apps/desktop/renderer/src/components/rel02-classification.test.tsx
 *   - apps/desktop/renderer/src/features/dashboard/manual-sync.test.tsx
 *   - apps/desktop/renderer/src/features/detailed-progress/DetailedProgressController.tsx
 *   - apps/desktop/renderer/src/features/detailed-progress/detailed-progress.test.tsx
 *   - apps/desktop/renderer/src/features/detailed-progress/index.ts
 *   - apps/desktop/renderer/src/features/projects/project-sync-status.test.tsx
 *   - apps/desktop/renderer/src/features/projects/sync-mode.test.tsx
 *   - tests/appearance/fixtures.tsx
 *   - tests/appearance/ui-integrate-01-fixture.tsx
 *   - tests/appearance/ui-recovery-01-fixture.tsx
 */
import { syncModeLabel } from "../projects/sync-mode";
import { ProjectSyncStatus } from "../projects";
import { SyncRecovery } from "../../components/SyncIssues";
import type { ActionFeedbackState } from "../../components";
import { ActionFeedback } from "../../components";
import { Button, ProgressBlock, DialogShell, LoadingContent } from "../../components";
import type {
  DetailedProgressIntent,
  DetailedProgressSnapshot,
} from "./detailed-progress.types";
import "./detailed-progress.css";


export interface DetailedProgressProps {
  onOpenSettings?: () => void;
  pending?: boolean;
  feedback?: ActionFeedbackState | null;
  snapshot?: DetailedProgressSnapshot;
  loadingError?: boolean;
  onRetry?: () => void;
  onClose: () => void;
  onIntent: (intent: DetailedProgressIntent) => void;
}

export function DetailedProgress({ pending = false, feedback, snapshot, onClose, onIntent, onOpenSettings, loadingError = false, onRetry = () => {} }: DetailedProgressProps) {
  const isActive = Boolean(snapshot && snapshot.activity !== "idle");
  const canCancel = Boolean(snapshot?.cancelable) &&
    (snapshot?.activity === "queued" || snapshot?.activity === "syncing");
  const finalCounts = !isActive ? snapshot?.latestRun?.counts : undefined;

  return (
    <DialogShell open title="Detailed Progress" className="dn-detailed-progress__window"
      revealContent={Boolean(snapshot)} onDismiss={onClose}
      actions={snapshot ? (<footer className="dn-detailed-progress__footer">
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
              {snapshot.projectPaused || snapshot.condition === "pausedProject" ? <Button disabled={pending} onClick={() => onIntent({ type: "resumeProject" })}>Resume Project</Button> : null}
              {snapshot.latestRun?.outcome !== "success" &&
              snapshot.latestRun?.retryAvailable ? (
                <Button disabled={pending || snapshot.projectPaused || (snapshot.condition !== "normal" && snapshot.condition !== "pausedGlobally")} variant="primary" onClick={() => onIntent({ type: "retryRun" })}>
                  Retry
                </Button>
              ) : null}
              <Button onClick={onClose}>Close</Button>
            </div>
          )}
        </footer>) : <Button onClick={onClose}>Close</Button>}>
      {snapshot ? (<div className="dn-detailed-progress__content">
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
              <ProjectSyncStatus snapshot={snapshot} />
            </div>
          </section>

          {isActive ? <SyncRecovery condition={snapshot.condition} maintenance={snapshot.maintenance}
            onOpenSettings={onOpenSettings} onOpenFolder={() => onIntent({ type: "openFolder" })} /> : null}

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
          {!isActive && syncModeLabel(snapshot.latestRun?.mode) ? <div><dt>Latest synchronization</dt><dd>{syncModeLabel(snapshot.latestRun?.mode)}</dd></div> : null}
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

          {!isActive ? <SyncRecovery condition={snapshot.condition} run={snapshot.latestRun} maintenance={snapshot.maintenance}
            onOpenSettings={onOpenSettings} onOpenFolder={() => onIntent({ type: "openFolder" })} /> : null}
          {!isActive && (snapshot.projectPaused || snapshot.condition === "pausedProject") ? <p>Resume this project before retrying.</p> : null}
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
        </div>) : <div className="dn-detailed-progress__content">
        <LoadingContent title="Detailed Progress" error={loadingError} retry={onRetry} />
      </div>}
    </DialogShell>
  );
}
