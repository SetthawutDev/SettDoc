/*
 * Purpose: Presents quit confirmation behavior and translates user interaction through the renderer's typed service boundary.
 * Used by:
 *   - apps/desktop/renderer/src/components/page-reveal.test.tsx
 *   - apps/desktop/renderer/src/features/quit-confirmation/QuitConfirmationController.tsx
 *   - apps/desktop/renderer/src/features/quit-confirmation/index.ts
 *   - apps/desktop/renderer/src/features/quit-confirmation/quit-confirmation.test.tsx
 *   - tests/appearance/fixtures.tsx
 */
import { useState } from "react";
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
  const [selectedOutcome, setSelectedOutcome] = useState<"continue" | "quit">(
    snapshot.phase === "stopping" ? "quit" : "continue",
  );
  const isWorking = snapshot.phase === "stopping" || snapshot.phase === "continuing";
  const hasContinued = snapshot.phase === "continued";
  const confirmSelection = () => {
    if (selectedOutcome === "quit") {
      onIntent({ type: "quitAndStopSyncing" });
      return;
    }

    onIntent({
      type: snapshot.phase === "unableToStart"
        ? "retryContinueInBackground"
        : "continueInBackground",
    });
  };

  return (
    <DialogShell
      open
      title="Quit SettDoc?"
      description="Closing the window keeps SettDoc available. Quitting can also stop background synchronization."
      onDismiss={isWorking || hasContinued ? undefined : onCancel}
      actions={
        !hasContinued ? (
          <>
            <Button disabled={isWorking} onClick={onCancel}>Cancel</Button>
            <div className="dn-quit-confirmation__action-group">
              <Button
                disabled={isWorking}
                variant={selectedOutcome === "quit" ? "destructive" : "primary"}
                onClick={confirmSelection}
              >
                {snapshot.phase === "stopping"
                  ? "Stopping…"
                  : snapshot.phase === "continuing"
                    ? "Confirming…"
                    : selectedOutcome === "quit"
                      ? "Quit and Stop Syncing"
                      : snapshot.phase === "unableToStart"
                        ? "Try Again"
                        : "Continue Syncing in Background"}
              </Button>
            </div>
          </>
        ) : null
      }
    >
      <div className="dn-quit-confirmation">
        {snapshot.activeProjectName ? (
          <div className="dn-quit-confirmation__activity">
            <header>
              <h3>Current synchronization state</h3>
              <StatusBadge tone="active">Syncing</StatusBadge>
            </header>
            <p>{snapshot.activeProjectName} is currently synchronizing.</p>
            <small>Closing the window keeps synchronization available in the background.</small>
          </div>
        ) : null}

        <fieldset
          className="dn-quit-confirmation__choice-group"
          disabled={isWorking || hasContinued}
        >
          <legend className="dn-quit-confirmation__choice-label">Choose quit behavior</legend>
          <div className="dn-quit-confirmation__choices">
            <label className="dn-quit-confirmation__choice">
              <input
                aria-label="Continue Syncing in Background"
                checked={selectedOutcome === "continue"}
                name="quit-outcome"
                type="radio"
                value="continue"
                onChange={() => setSelectedOutcome("continue")}
              />
              <div>
                <header>
                  <h3>Continue Syncing in Background</h3>
                  <StatusBadge tone="active">Recommended</StatusBadge>
                </header>
                <p>Close this window after SettDoc confirms background synchronization is available.</p>
              </div>
            </label>
            <label className="dn-quit-confirmation__choice">
              <input
                aria-label="Quit and Stop Syncing"
                checked={selectedOutcome === "quit"}
                name="quit-outcome"
                type="radio"
                value="quit"
                onChange={() => setSelectedOutcome("quit")}
              />
              <div>
                <header>
                  <h3>Quit and Stop Syncing</h3>
                  <StatusBadge tone="neutral">Full shutdown</StatusBadge>
                </header>
                <p>Stop background synchronization and quit SettDoc. Local mirrored files remain intact.</p>
              </div>
            </label>
          </div>
        </fieldset>

        {!hasContinued ? (
          <p className="dn-quit-confirmation__availability">
            <span aria-hidden="true">◇</span>
            Background continuation is confirmed before the window closes.
          </p>
        ) : null}

        {snapshot.phase === "unableToStart" ? (
          <Callout title="Unable to Start Background Syncing" tone="error">
            SettDoc has not closed. Try again, quit and stop syncing, or cancel.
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
