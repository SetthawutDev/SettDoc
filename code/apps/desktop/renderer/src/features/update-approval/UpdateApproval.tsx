import { Button, Callout, DialogShell, Panel, StatusBadge } from "../../components";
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
      title="DocNest Update Available"
      description="Review the version change and choose when to continue."
      onDismiss={isHandedOff ? undefined : later}
      actions={
        !isHandedOff ? (
          <>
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
          </>
        ) : null
      }
    >
      <div className="dn-update-approval">
        <Panel className="dn-update-approval__versions" title="Version comparison">
          <dl>
            <div>
              <dt>Installed version</dt>
              <dd>{snapshot.installedVersion}</dd>
            </div>
            <div>
              <dt>Available version</dt>
              <dd>{snapshot.availableVersion}</dd>
            </div>
          </dl>
        </Panel>

        {snapshot.phase === "awaitingDecision" ? (
          <p className="dn-update-approval__explanation">
            DocNest will verify the update, then wait until active work reaches a safe point before
            handing off installation.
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
            DocNest {snapshot.installedVersion} and your data remain intact. Retry now or choose
            Later.
          </Callout>
        ) : null}

        {snapshot.phase === "deferred" ? (
          <Callout title="Update Deferred" tone="neutral">
            DocNest will continue using version {snapshot.installedVersion}.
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
