import { Button, Callout, DialogShell, StatusBadge } from "../../components";
import type {
  QuitConfirmationIntent,
  QuitConfirmationSnapshot,
} from "./quit-confirmation.types";
import "./quit-confirmation.css";

export interface QuitConfirmationProps {
  snapshot: QuitConfirmationSnapshot;
  onCancel: () => void;
  onIntent: (intent: QuitConfirmationIntent) => void;
}

export function QuitConfirmation({ snapshot, onCancel, onIntent }: QuitConfirmationProps) {
  const isWorking = snapshot.phase === "stopping" || snapshot.phase === "continuing";
  const hasContinued = snapshot.phase === "continued";

  return (
    <DialogShell
      open
      title="Quit DocNest?"
      description="Closing the window keeps DocNest available. Quitting can also stop background synchronization."
      onDismiss={isWorking || hasContinued ? undefined : onCancel}
      actions={
        !hasContinued ? (
          <>
            <Button disabled={isWorking} onClick={onCancel}>
              Cancel
            </Button>
            <Button
              disabled={isWorking}
              variant="destructive"
              onClick={() => onIntent({ type: "quitAndStopSyncing" })}
            >
              {snapshot.phase === "stopping" ? "Stopping…" : "Quit and Stop Syncing"}
            </Button>
            {snapshot.phase === "unableToStart" ? (
              <Button
                variant="primary"
                onClick={() => onIntent({ type: "retryContinueInBackground" })}
              >
                Try Again
              </Button>
            ) : (
              <Button
                disabled={isWorking}
                variant="primary"
                onClick={() => onIntent({ type: "continueInBackground" })}
              >
                {snapshot.phase === "continuing"
                  ? "Confirming…"
                  : "Continue Syncing in Background"}
              </Button>
            )}
          </>
        ) : null
      }
    >
      <div className="dn-quit-confirmation">
        {snapshot.activeProjectName ? (
          <div className="dn-quit-confirmation__activity">
            <StatusBadge tone="active">Syncing</StatusBadge>
            <p>{snapshot.activeProjectName} is currently synchronizing.</p>
          </div>
        ) : null}

        <div className="dn-quit-confirmation__choices">
          <section>
            <h3 className="dn-type-title-small">Continue in Background</h3>
            <p>Close this window after DocNest confirms background synchronization is available.</p>
          </section>
          <section>
            <h3 className="dn-type-title-small">Quit and Stop</h3>
            <p>Stop background synchronization and quit DocNest.</p>
          </section>
        </div>

        {snapshot.phase === "unableToStart" ? (
          <Callout title="Unable to Start Background Syncing" tone="error">
            DocNest has not closed. Try again, quit and stop syncing, or cancel.
          </Callout>
        ) : null}

        {hasContinued ? (
          <Callout title="Background Syncing Available" tone="neutral">
            <StatusBadge tone="success">Confirmed</StatusBadge> The window can now close while
            synchronization continues.
          </Callout>
        ) : null}
      </div>
    </DialogShell>
  );
}
