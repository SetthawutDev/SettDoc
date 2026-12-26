/*
 * Purpose: Presents project details behavior and translates user interaction through the renderer's typed service boundary.
 * Used by:
 *   - apps/desktop/renderer/src/app/ui-recovery.test.tsx
 *   - apps/desktop/renderer/src/components/page-reveal.test.tsx
 *   - apps/desktop/renderer/src/components/rel02-classification.test.tsx
 *   - apps/desktop/renderer/src/components/rel03-recovery.test.tsx
 *   - apps/desktop/renderer/src/features/dashboard/manual-sync.test.tsx
 *   - apps/desktop/renderer/src/features/project-details/ProjectDetailsController.tsx
 *   - apps/desktop/renderer/src/features/project-details/index.ts
 *   - apps/desktop/renderer/src/features/project-details/project-details.test.tsx
 *   - apps/desktop/renderer/src/features/projects/project-sync-status.test.tsx
 *   - apps/desktop/renderer/src/features/projects/sync-mode.test.tsx
 *   - tests/appearance/fixtures.tsx
 *   - tests/appearance/ui-recovery-01-fixture.tsx
 */
import { manualSyncUnavailableReason } from "../projects/manual-sync-reason";
import { syncModeLabel } from "../projects/sync-mode";
import { ProjectSyncStatus, presentRunOutcome } from "../projects";
import { SyncRecovery } from "../../components/SyncIssues";
import type { ActionFeedbackState } from "../../components";
import { interactionKey } from "../../services";
import {
  ActionFeedback,
  Button,
  MainWindowShell,
  LoadFeedback,
  Panel,
  PathRow,
  ProgressBlock,
  SyncAction,
  StatusBadge,
} from "../../components";
import { ProjectTree } from "./ProjectTree";
import type {
  ProjectDetailsIntent,
  ProjectDetailsSnapshot,
} from "./project-details.types";
import "./project-details.css";

function ProjectAttention({
  snapshot,
  onOpenSettings,
  onOpenFolder,
}: {
  snapshot: ProjectDetailsSnapshot;
  onOpenSettings?: () => void;
  onOpenFolder: () => void;
}) {
  return <SyncRecovery condition={snapshot.condition} run={snapshot.latestRun} maintenance={snapshot.maintenance} historical collapseHistory={snapshot.activity !== "idle"}
    onOpenSettings={onOpenSettings} onOpenFolder={onOpenFolder} />;
}

function LatestRunPanel({ snapshot }: { snapshot: ProjectDetailsSnapshot }) {
  if (!snapshot.latestRun) {
    return (
      <Panel title="Latest completed synchronization">
        <p className="dn-project-details__muted">No completed synchronization yet.</p>
      </Panel>
    );
  }

  const presentation = presentRunOutcome(snapshot.latestRun);
  const showHistoricalOutcome = snapshot.activity !== "idle" || snapshot.condition === "offline" || snapshot.condition === "storageUnavailable"
    || (snapshot.maintenance && snapshot.latestRun.outcome !== "failed" && presentation.label !== "Attention");
  const { counts } = snapshot.latestRun;

  return (
    <Panel
      title="Latest completed synchronization"
      actions={showHistoricalOutcome ? <StatusBadge tone={presentation.tone}>{presentation.label}</StatusBadge> : undefined}
    >
      <p className="dn-project-details__run-time">{snapshot.latestRun.when}{syncModeLabel(snapshot.latestRun.mode) ? ` · ${syncModeLabel(snapshot.latestRun.mode)}` : ""}</p>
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
  loadingDetails?: boolean;
  loadError?: boolean;
  onRetry?: () => void;
  onOpenSettings?: () => void;
  feedback?: ActionFeedbackState | null;
  pending?: ReadonlySet<string>;
  snapshot: ProjectDetailsSnapshot;
  onBack: () => void;
  onIntent: (intent: ProjectDetailsIntent) => void | Promise<boolean | void>;
}

export function ProjectDetails({ pending = new Set(), feedback, snapshot, onBack, onIntent, onOpenSettings, loadingDetails = false, loadError = false, onRetry = () => {} }: ProjectDetailsProps) {
  const isActive = snapshot.activity === "queued" || snapshot.activity === "syncing";
  const isCanceling = snapshot.activity === "canceling";
  const busy = (type: string) => pending.has(interactionKey({ type }));
  const syncReason = manualSyncUnavailableReason(snapshot,
    busy("syncProject") || busy("retryProject") || busy("pauseProject") || busy("resumeProject"));
  const syncUnavailable = Boolean(syncReason);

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
          {snapshot.projectPaused || snapshot.condition === "pausedProject" ? (
            <Button disabled={busy("resumeProject")} onClick={() => onIntent({ type: "resumeProject" })}>{busy("resumeProject") ? "Resuming…" : "Resume"}</Button>
          ) : snapshot.condition !== "pausedGlobally" && !isCanceling ? (
            <Button disabled={busy("pauseProject")} onClick={() => onIntent({ type: "pauseProject" })}>{busy("pauseProject") ? "Pausing…" : "Pause"}</Button>
          ) : null}
          <SyncAction
            label="Sync"
            disabled={syncUnavailable}
            pending={busy("syncProject")}
            unavailableReason={syncReason}
            onSync={(mode) => onIntent({ type: "syncProject", ...(mode ? { mode } : {}) })}
          />
        </>
      }
    >
      <main className="dn-project-details-content dn-page-reveal">
        <ActionFeedback feedback={feedback ?? null} />
        <Panel className="dn-project-details-identity">
          <div className="dn-project-details-identity__heading">
            <div>
              <p className="dn-project-details__eyebrow">Project</p>
              <h1 className="dn-type-title-large">{snapshot.title}</h1>
            </div>
            <ProjectSyncStatus snapshot={snapshot} />
          </div>
          {!loadingDetails ? <div className="dn-project-details__source">
            <span>Notion root URL</span>
            <code className="dn-type-data">{snapshot.notionRootUrl}</code>
          </div> : null}
          <PathRow
            label={`${snapshot.title} local path`}
            path={snapshot.localPath}
            copyPending={busy("copyPath")}
            openPending={busy("openFolder")}
            openDisabled={snapshot.condition === "storageUnavailable" || snapshot.localPath === "Not configured"}
            openUnavailableReason={snapshot.localPath === "Not configured" ? "Choose a storage location in Settings to open this folder."
              : snapshot.condition === "storageUnavailable" ? "Restore access to the storage location to open this folder." : undefined}
            onCopy={snapshot.localPath === "Not configured" ? undefined : () => onIntent({ type: "copyPath" })}
            onOpen={() => onIntent({ type: "openFolder" })}
          />
        </Panel>

        <ProjectAttention snapshot={snapshot} onOpenSettings={onOpenSettings} onOpenFolder={() => onIntent({ type: "openFolder" })} />
        {syncReason ? <p>{syncReason}</p> : null}
        {snapshot.activity === "idle" && snapshot.latestRun?.retryAvailable ? (
          <Button disabled={syncUnavailable || busy("retryProject")} onClick={() => onIntent({ type: "retryProject" })}>Retry</Button>
        ) : null}


        <div className="dn-project-details-layout">
          <Panel className="dn-project-details-tree-panel" title="Local mirror">
            {loadingDetails ? <LoadFeedback label="Local mirror" error={loadError} retry={onRetry} /> : <ProjectTree
              nodes={snapshot.tree}
              pending={pending}
              onReveal={(nodeKey) => onIntent({ type: "revealFile", nodeKey })}
            />}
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
                Stop managing this project in SettDoc. Confirmation happens before removal.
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
