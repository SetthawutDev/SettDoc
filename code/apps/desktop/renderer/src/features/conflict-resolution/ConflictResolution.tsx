import { Button, Callout, DialogShell, PathRow, StatusBadge } from "../../components";
import type {
  ConflictResolutionIntent,
  ConflictResolutionSnapshot,
} from "./conflict-resolution.types";
import "./conflict-resolution.css";

export interface ConflictResolutionProps {
  snapshot: ConflictResolutionSnapshot;
  onIntent: (intent: ConflictResolutionIntent) => void;
}

export function ConflictResolution({ snapshot, onIntent }: ConflictResolutionProps) {
  const isDeciding = snapshot.phase === "keepingLocal" || snapshot.phase === "replacing";
  const isUnavailable = snapshot.phase === "replacementUnavailable";
  const defer = () => {
    if (!isDeciding) onIntent({ type: "later" });
  };

  return (
    <DialogShell
      open
      title="Resolve Local Edit"
      description={`A local edit was found in ${snapshot.fileName}. Nothing has been overwritten.`}
      onDismiss={defer}
      actions={
        <>
          <Button disabled={isDeciding} onClick={defer}>
            Later
          </Button>
          {isUnavailable ? (
            <Button variant="primary" onClick={() => onIntent({ type: "retryReplacement" })}>
              Retry
            </Button>
          ) : (
            <>
              <Button
                disabled={isDeciding}
                onClick={() => onIntent({ type: "keepLocal" })}
              >
                {snapshot.phase === "keepingLocal" ? "Keeping Local…" : "Keep Local"}
              </Button>
              <Button
                disabled={isDeciding}
                variant="destructive"
                onClick={() => onIntent({ type: "replaceWithLatest" })}
              >
                {snapshot.phase === "replacing"
                  ? "Replacing…"
                  : "Replace with Latest Notion"}
              </Button>
            </>
          )}
        </>
      }
    >
      <div className="dn-conflict-resolution">
        <div className="dn-conflict-resolution__context">
          <span>Project</span>
          <strong>{snapshot.projectName}</strong>
        </div>
        <PathRow label="Affected local file" path={snapshot.localPath} />

        {snapshot.phase === "deferred" ? (
          <StatusBadge tone="neutral">Decision saved for later</StatusBadge>
        ) : null}

        {isUnavailable ? (
          <Callout title="Latest Notion Version Unavailable" tone="error">
            Your local file is still preserved. Retry when the latest source is available, or
            choose Later.
          </Callout>
        ) : (
          <div className="dn-conflict-resolution__choices">
            <section>
              <h3 className="dn-type-title-small">Keep Local</h3>
              <p>Keep this local file unchanged and leave this conflict resolved locally.</p>
            </section>
            <section>
              <h3 className="dn-type-title-small">Replace with Latest Notion</h3>
              <p>Discard the local edit after the latest Notion version is validated.</p>
            </section>
            <section>
              <h3 className="dn-type-title-small">Later</h3>
              <p>Keep the conflict unresolved. Other files can continue synchronizing.</p>
            </section>
          </div>
        )}
      </div>
    </DialogShell>
  );
}
