import { Button, Callout, DialogShell, PathRow, StatusBadge } from "../../components";
import type { RemoveProjectIntent, RemoveProjectSnapshot } from "./remove-project.types";
import "./remove-project.css";

export interface RemoveProjectProps {
  snapshot: RemoveProjectSnapshot;
  onCancel: () => void;
  onIntent: (intent: RemoveProjectIntent) => void;
}

export function RemoveProject({ snapshot, onCancel, onIntent }: RemoveProjectProps) {
  const isFirstStep = snapshot.phase === "confirm";
  const isChoosing = snapshot.phase === "chooseFiles";
  const isDeleting = snapshot.phase === "deleting";
  const isComplete = snapshot.phase === "keptFiles" || snapshot.phase === "deletedManagedFiles";

  return (
    <DialogShell
      open
      title={isFirstStep ? "Remove Project?" : isComplete ? "Project Removed" : "Local Files"}
      description={
        isFirstStep
          ? `Stop synchronizing ${snapshot.projectName} with DocNest.`
          : isComplete
            ? `${snapshot.projectName} is no longer configured in DocNest.`
            : "Choose what happens to this project's local files."
      }
      onDismiss={isDeleting ? undefined : onCancel}
      actions={
        <>
          <Button disabled={isDeleting} onClick={onCancel}>
            Cancel
          </Button>
          {isFirstStep ? (
            <Button variant="primary" onClick={() => onIntent({ type: "continue" })}>
              Continue
            </Button>
          ) : null}
          {isChoosing ? (
            <>
              <Button
                variant="primary"
                onClick={() => onIntent({ type: "removeProject", localFiles: "keep" })}
              >
                Keep Local Files
              </Button>
              <Button
                variant="destructive"
                onClick={() =>
                  onIntent({ type: "removeProject", localFiles: "deleteManaged" })
                }
              >
                Delete Local Files
              </Button>
            </>
          ) : null}
          {isDeleting ? (
            <Button disabled variant="destructive">
              Deleting…
            </Button>
          ) : null}
        </>
      }
    >
      <div className="dn-remove-project">
        <div className="dn-remove-project__identity">
          <span>Project</span>
          <strong>{snapshot.projectName}</strong>
        </div>
        <PathRow label="Local project folder" path={snapshot.localPath} />

        {isFirstStep ? (
          <Callout title="Notion Content Is Unchanged" tone="neutral">
            Removing this project only stops DocNest synchronization. Nothing is deleted from
            Notion.
          </Callout>
        ) : null}

        {isChoosing ? (
          <div className="dn-remove-project__choices">
            <section>
              <StatusBadge tone="success">Recommended</StatusBadge>
              <h3 className="dn-type-title-small">Keep Local Files</h3>
              <p>Remove the DocNest project configuration and leave the entire folder in place.</p>
            </section>
            <section className="dn-remove-project__destructive-choice">
              <h3 className="dn-type-title-small">Delete Local Files</h3>
              <p>
                Delete files managed by DocNest. Modified or unmanaged files remain protected.
                This action cannot be undone.
              </p>
            </section>
          </div>
        ) : null}

        {isDeleting ? (
          <Callout title="Deleting DocNest Files…" tone="attention">
            The project configuration and eligible local files are being removed. Modified and
            unmanaged files remain protected.
          </Callout>
        ) : null}

        {snapshot.phase === "keptFiles" ? (
          <Callout title="Local Files Preserved" tone="neutral">
            The local project folder remains in place.
          </Callout>
        ) : null}

        {snapshot.phase === "deletedManagedFiles" ? (
          <Callout title="Removal Complete" tone="neutral">
            DocNest-managed files were removed. Protected local files, if any, remain in the
            project folder.
          </Callout>
        ) : null}

        {snapshot.phase === "failure" ? (
          <Callout title="Project Was Not Removed" tone="error">
            The project configuration and local files are unchanged. Cancel and try again later.
          </Callout>
        ) : null}
      </div>
    </DialogShell>
  );
}
