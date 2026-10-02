import type { ActionFeedbackState } from "../../components";
import { ActionFeedback } from "../../components";
import { useState } from "react";
import { Button, Callout, DialogShell, PathRow, StatusBadge } from "../../components";
import type {
  ConflictResolutionIntent,
  ConflictResolutionSnapshot,
} from "./conflict-resolution.types";
import "./conflict-resolution.css";

export interface ConflictResolutionProps {
  pending?: boolean;
  feedback?: ActionFeedbackState | null;
  snapshot: ConflictResolutionSnapshot;
  onIntent: (intent: ConflictResolutionIntent) => void;
}

export function ConflictResolution({ pending = false, feedback, snapshot, onIntent }: ConflictResolutionProps) {
  const [selectedResolution, setSelectedResolution] = useState<"keepLocal" | "replaceWithLatest">(
    snapshot.phase === "replacing" ? "replaceWithLatest" : "keepLocal",
  );
  const isDeciding = pending || snapshot.phase === "keepingLocal" || snapshot.phase === "replacing";
  const isUnavailable = snapshot.phase === "replacementUnavailable";
  const defer = () => {
    if (!isDeciding) onIntent({ type: "later" });
  };

  return (
    <DialogShell
      open
      title={
        <>
          <span aria-hidden="true">Conflict Resolution</span>
          <span className="dn-conflict-resolution__accessible-title">Resolve Local Edit</span>
        </>
      }
      onDismiss={isDeciding ? undefined : defer}
      actions={
        <>
          <div className="dn-conflict-resolution__defer-action">
            <Button disabled={isDeciding} onClick={defer}>Later</Button>
            <span>Skips this file for now; remains unresolved</span>
          </div>
          <div className="dn-conflict-resolution__decision-actions">
            {isUnavailable ? (
              <Button disabled={isDeciding} variant="primary" onClick={() => onIntent({ type: "retryReplacement" })}>
                Retry
              </Button>
            ) : (
              <Button
                disabled={isDeciding}
                variant={selectedResolution === "replaceWithLatest" ? "destructive" : "primary"}
                onClick={() => onIntent({ type: selectedResolution })}
              >
                {snapshot.phase === "keepingLocal"
                  ? "Keeping Local…"
                  : snapshot.phase === "replacing"
                    ? "Replacing…"
                    : selectedResolution === "keepLocal"
                      ? "Keep Local"
                      : "Replace with Latest Notion"}
              </Button>
            )}
          </div>
        </>
      }
    >
      <div className="dn-conflict-resolution">
        <ActionFeedback feedback={feedback ?? null} />
        <section className="dn-conflict-resolution__attention">
          <span className="dn-conflict-resolution__warning" aria-hidden="true">!</span>
          <div>
            <StatusBadge tone="attention">Conflict Detected · Action Required</StatusBadge>
            <h3>File modified locally and in Notion</h3>
            <p>
              A local edit was found in {snapshot.fileName}. Nothing has been overwritten.
              Your local edits are preserved while you decide; other files can continue syncing.
            </p>
          </div>
        </section>

        <div className="dn-conflict-resolution__context-card">
          <div className="dn-conflict-resolution__context">
            <span>Project</span>
            <strong>{snapshot.projectName}</strong>
          </div>
          <PathRow label="Affected local file" path={snapshot.localPath} />
          <p className="dn-conflict-resolution__preserved">
            <span aria-hidden="true" /> Local edits preserved
          </p>
        </div>

        {snapshot.failure ? <Callout title="Conflict Decision Was Not Completed" tone="error">Your local file is preserved. Try again, or choose Later to leave the conflict unresolved.</Callout> : null}

        {snapshot.phase === "deferred" ? (
          <StatusBadge tone="neutral">Decision saved for later</StatusBadge>
        ) : null}

        {isUnavailable ? (
          <Callout title="Latest Notion Version Unavailable" tone="error">
            Your local file is still preserved. Retry when the latest source is available, or
            choose Later.
          </Callout>
        ) : (
          <fieldset className="dn-conflict-resolution__strategy" disabled={isDeciding}>
            <legend className="dn-conflict-resolution__strategy-label">Select resolution strategy</legend>
            <div className="dn-conflict-resolution__choices">
              <label className="dn-conflict-resolution__choice dn-conflict-resolution__choice--safe">
                <input
                  aria-label="Keep Local"
                  checked={selectedResolution === "keepLocal"}
                  name="conflict-resolution"
                  type="radio"
                  value="keepLocal"
                  onChange={() => setSelectedResolution("keepLocal")}
                />
                <div className="dn-conflict-resolution__choice-content">
                  <h3>Keep Local</h3>
                  <p>Keep this local file unchanged and leave this conflict resolved locally.</p>
                  <strong>Recommended safe choice</strong>
                </div>
              </label>
              <label className="dn-conflict-resolution__choice dn-conflict-resolution__choice--destructive">
                <input
                  aria-label="Replace with Latest Notion"
                  checked={selectedResolution === "replaceWithLatest"}
                  name="conflict-resolution"
                  type="radio"
                  value="replaceWithLatest"
                  onChange={() => setSelectedResolution("replaceWithLatest")}
                />
                <div className="dn-conflict-resolution__choice-content">
                  <h3>Replace with Latest Notion</h3>
                  <p>Discard the local edit after the latest Notion version is validated.</p>
                  <strong>Destructive replacement · Not default</strong>
                </div>
              </label>
            </div>
          </fieldset>
        )}
      </div>
    </DialogShell>
  );
}
