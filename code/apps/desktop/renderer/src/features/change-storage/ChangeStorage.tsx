import {
  Button,
  Callout,
  DialogShell,
  PathRow,
  ProgressBlock,
  StatusBadge,
} from "../../components";
import type { ChangeStorageIntent, ChangeStorageSnapshot } from "./change-storage.types";
import "./change-storage.css";

export interface ChangeStorageProps {
  snapshot: ChangeStorageSnapshot;
  onCancel: () => void;
  onIntent: (intent: ChangeStorageIntent) => void;
}

export function ChangeStorage({ snapshot, onCancel, onIntent }: ChangeStorageProps) {
  const isActive = snapshot.phase === "moving" || snapshot.phase === "creatingFresh";
  const isSuccess = snapshot.phase === "moved" || snapshot.phase === "createdFresh";
  const canMove = snapshot.phase !== "originalUnavailable" && !isActive && !isSuccess;
  const canCreateFresh = snapshot.phase !== "invalidDestination" && !isActive && !isSuccess;

  return (
    <DialogShell
      open
      title="Change Main Storage"
      description="Choose how DocNest should use the validated new main folder."
      onDismiss={isActive ? undefined : onCancel}
      actions={
        <>
          <Button disabled={isActive} onClick={onCancel}>
            Cancel
          </Button>
          {!isSuccess ? (
            <>
              <Button
                disabled={!canMove}
                variant="primary"
                onClick={() => onIntent({ type: "moveExistingMirrors" })}
              >
                {snapshot.phase === "moving" ? "Moving…" : "Move Existing Mirrors"}
              </Button>
              <Button
                disabled={!canCreateFresh}
                onClick={() => onIntent({ type: "createFreshMirrors" })}
              >
                {snapshot.phase === "creatingFresh"
                  ? "Creating…"
                  : "Create Fresh Mirrors"}
              </Button>
            </>
          ) : null}
        </>
      }
    >
      <div className="dn-change-storage">
        <div className="dn-change-storage__paths">
          <div>
            <span>Current main folder</span>
            <PathRow label="Current main folder" path={snapshot.currentPath} />
          </div>
          <div>
            <span>New main folder</span>
            <PathRow label="New main folder" path={snapshot.newPath} />
          </div>
        </div>

        {!isSuccess ? (
          <div className="dn-change-storage__choices">
            <section>
              <h3 className="dn-type-title-small">Move Existing Mirrors</h3>
              <p>Move current project mirrors to the new shared main folder.</p>
            </section>
            <section>
              <h3 className="dn-type-title-small">Create Fresh Mirrors</h3>
              <p>Create new mirrors in the selected folder and keep the existing folder unchanged.</p>
            </section>
          </div>
        ) : null}

        {isActive ? (
          <ProgressBlock
            label="Storage change progress"
            progress={snapshot.progress ?? { kind: "indeterminate" }}
            stage={
              snapshot.phase === "moving"
                ? "Moving existing mirrors…"
                : "Creating fresh mirrors…"
            }
          />
        ) : null}

        {snapshot.phase === "invalidDestination" ? (
          <Callout title="New Folder Unavailable" tone="error">
            The selected folder cannot be used. The original destination remains active.
          </Callout>
        ) : null}

        {snapshot.phase === "originalUnavailable" ? (
          <Callout title="Original Volume Unavailable" tone="error">
            Existing mirrors cannot be moved while the original volume is unavailable. The
            configured destination has not changed.
          </Callout>
        ) : null}

        {snapshot.phase === "failure" ? (
          <Callout title="Storage Location Was Not Changed" tone="error">
            The operation could not be completed. The original destination remains active.
          </Callout>
        ) : null}

        {isSuccess ? (
          <Callout title="Main Storage Updated" tone="neutral">
            <StatusBadge tone="success">Complete</StatusBadge>{" "}
            {snapshot.phase === "moved"
              ? "Existing mirrors are now in the new main folder."
              : "Fresh mirrors will use the new main folder; the original folder was retained."}
          </Callout>
        ) : null}
      </div>
    </DialogShell>
  );
}
