/*
 * Purpose: Presents update approval behavior and translates user interaction through the renderer's typed service boundary.
 * Used by:
 *   - apps/desktop/renderer/src/components/page-reveal.test.tsx
 *   - apps/desktop/renderer/src/features/update-approval/UpdateApprovalController.tsx
 *   - apps/desktop/renderer/src/features/update-approval/index.ts
 *   - apps/desktop/renderer/src/features/update-approval/update-approval.test.tsx
 */
import { Button, Callout, DialogShell, StatusBadge } from "../../components";
import type { UpdateApprovalIntent, UpdateApprovalSnapshot } from "./update-approval.types";
import "./update-approval.css";

export interface UpdateApprovalProps {
  snapshot: UpdateApprovalSnapshot;
  onIntent: (intent: UpdateApprovalIntent) => void;
}

export function UpdateApproval({ snapshot, onIntent }: UpdateApprovalProps) {
  const isWorking =
    snapshot.phase === "verifying" || snapshot.phase === "waitingForSafePoint";
  const isHandedOff = snapshot.phase === "handedOff";
  const later = () => onIntent({ type: "later" });

  return (
    <DialogShell
      open
      title={
        <>
          <span aria-hidden="true">Update Available</span>
          <span className="dn-update-approval__accessible-title">SettDoc Update Available</span>
        </>
      }
      description="A newer compatible version of SettDoc is ready. Installation requires explicit approval."
      onDismiss={isHandedOff ? undefined : later}
      actions={
        !isHandedOff ? (
          <div className="dn-update-approval__footer-content">
            <span>Choosing Later or closing keeps {snapshot.installedVersion} active.</span>
            <div>
              <Button onClick={later}>Later</Button>
              {snapshot.phase === "failure" ? (
                <Button variant="primary" onClick={() => onIntent({ type: "retryUpdate" })}>
                  Retry
                </Button>
              ) : (
                <Button
                  disabled={isWorking || snapshot.phase === "deferred"}
                  variant="primary"
                  onClick={() => onIntent({ type: "installUpdate" })}
                >
                  {snapshot.phase === "verifying"
                    ? "Verifying…"
                    : snapshot.phase === "waitingForSafePoint"
                      ? "Waiting…"
                      : "Install Update"}
                </Button>
              )}
            </div>
          </div>
        ) : null
      }
    >
      <div className="dn-update-approval">
        <section className="dn-update-approval__versions" aria-label="Version comparison">
          <div>
            <span>Installed version</span>
            <strong>{snapshot.installedVersion}</strong>
            <StatusBadge tone="neutral">Currently installed</StatusBadge>
          </div>
          <span className="dn-update-approval__version-arrow" aria-hidden="true">→</span>
          <div>
            <span>Available version</span>
            <strong>{snapshot.availableVersion}</strong>
            <StatusBadge tone="active">Available</StatusBadge>
          </div>
        </section>

        <section className="dn-update-approval__assurance">
          <span aria-hidden="true">◇</span>
          <p>
            Installation begins only after your approval. SettDoc verifies readiness and waits
            for a safe point without interrupting active work.
          </p>
        </section>

        <section className="dn-update-approval__integrity">
          <h3>Data integrity guarantee</h3>
          <p><span aria-hidden="true">✓</span> Mirrored projects and local edits remain intact.</p>
          <p><span aria-hidden="true">✓</span> If postponed or unsuccessful, the current version remains active.</p>
        </section>

        {snapshot.phase === "awaitingDecision" ? (
          <p className="dn-update-approval__explanation">
            Awaiting authorization. No installation changes occur until approved.
          </p>
        ) : null}

        {snapshot.phase === "verifying" ? (
          <Callout title="Verifying Update" tone="neutral">
            <StatusBadge tone="active">In progress</StatusBadge>
          </Callout>
        ) : null}

        {snapshot.phase === "waitingForSafePoint" ? (
          <Callout title="Waiting for a Safe Point" tone="attention">
            Active work will finish safely before installation continues.
          </Callout>
        ) : null}

        {snapshot.phase === "failure" ? (
          <Callout title="Update Was Not Installed" tone="error">
            SettDoc {snapshot.installedVersion} and your data remain intact. Retry now or choose
            Later.
          </Callout>
        ) : null}

        {snapshot.phase === "deferred" ? (
          <Callout title="Update Deferred" tone="neutral">
            SettDoc will continue using version {snapshot.installedVersion}.
          </Callout>
        ) : null}

        {isHandedOff ? (
          <Callout title="Ready to Install" tone="neutral">
            <StatusBadge tone="success">Verified</StatusBadge> Installation can now continue safely.
          </Callout>
        ) : null}
      </div>
    </DialogShell>
  );
}
