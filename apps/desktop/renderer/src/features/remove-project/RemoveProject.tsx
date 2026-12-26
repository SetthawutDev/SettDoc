/*
 * Purpose: Presents remove project behavior and translates user interaction through the renderer's typed service boundary.
 * Used by:
 *   - apps/desktop/renderer/src/components/LoadingSurface.test.tsx
 *   - apps/desktop/renderer/src/components/page-reveal.test.tsx
 *   - apps/desktop/renderer/src/features/remove-project/RemoveProjectController.tsx
 *   - apps/desktop/renderer/src/features/remove-project/index.ts
 *   - apps/desktop/renderer/src/features/remove-project/remove-project.test.tsx
 *   - tests/appearance/fixtures.tsx
 */
import type { ActionFeedbackState } from "../../components";
import { useState } from "react";
import { useFrontendState, useInteraction } from "../../services";
import { ActionFeedback, LoadingSurface, Button, Callout, DialogShell, PathRow, StatusBadge } from "../../components";
import type { RemoveProjectIntent, RemoveProjectSnapshot, RemoveProjectService } from "./remove-project.types";
import "./remove-project.css";

export interface RemoveProjectProps {
  pending?: boolean;
  feedback?: ActionFeedbackState | null;
  snapshot: RemoveProjectSnapshot;
  onCancel: () => void;
  onIntent: (intent: RemoveProjectIntent) => void;
  onRemoved?: () => void;
}

export function RemoveProject({ snapshot, onCancel, onIntent, onRemoved, pending = false, feedback }: RemoveProjectProps) {
  const [localFilesChoice, setLocalFilesChoice] = useState<"keep" | "deleteManaged">("keep");
  const isFirstStep = snapshot.phase === "confirm";
  const isChoosing = snapshot.phase === "chooseFiles";
  const isDeleting = snapshot.phase === "deleting";
  const isPending = pending || isDeleting || snapshot.pending === true;
  const isComplete = snapshot.phase === "keptFiles" || snapshot.phase === "deletedManagedFiles";
  const deletionAvailable = snapshot.managedDeletionAvailable !== false;
  const effectiveChoice = deletionAvailable ? localFilesChoice : "keep";

  return (
    <DialogShell
      open
      title={
        <>
          <span className="dn-remove-project__window-title" aria-hidden="true">
            <i /> Remove Project
          </span>
          <span className="dn-remove-project__step" aria-hidden="true">
            <b data-active={isFirstStep}>Step 1: Confirm</b>
            <span>→</span>
            <b data-active={!isFirstStep}>Step 2: Local mirror</b>
          </span>
          <span className="dn-remove-project__accessible-title">
            {isFirstStep ? "Remove Project?" : isComplete ? "Project Removed" : "Local Files"}
          </span>
        </>
      }
      onDismiss={isPending ? undefined : isComplete ? onRemoved ?? onCancel : onCancel}
      actions={
        <>
          {!isComplete ? <Button disabled={isPending} onClick={onCancel}>Cancel</Button> : null}
          <div className="dn-remove-project__primary-actions">
            {isFirstStep ? (
              <Button disabled={isPending} variant="primary" onClick={() => onIntent({ type: "continue" })}>
                Continue
              </Button>
            ) : null}
            {isChoosing ? (
              <Button
                disabled={isPending}
                variant={effectiveChoice === "deleteManaged" ? "destructive" : "primary"}
                onClick={() => onIntent({ type: "removeProject", localFiles: effectiveChoice })}
              >
                {isPending ? "Removing…" : effectiveChoice === "keep" ? "Keep Local Files" : "Delete Local Files"}
              </Button>
            ) : null}
            {isDeleting ? (
              <Button disabled variant="destructive">Deleting…</Button>
            ) : null}
            {isComplete ? <Button variant="primary" onClick={onRemoved ?? onCancel}>Done</Button> : null}
          </div>
        </>
      }
    >
      <div className="dn-remove-project">
        <ActionFeedback feedback={feedback ?? null} />
        <div className="dn-remove-project__identity-card">
          <span className="dn-remove-project__project-icon" aria-hidden="true">◇</span>
          <div className="dn-remove-project__identity">
            <strong>{snapshot.projectName}</strong>
            <PathRow label="Local project folder" path={snapshot.localPath} />
          </div>
          {!isFirstStep ? <StatusBadge tone="attention">Detaching</StatusBadge> : null}
        </div>

        {isFirstStep ? (
          <div className="dn-remove-project__confirm-copy">
            <h3>Stop synchronizing this project?</h3>
            <p>Removing {snapshot.projectName} detaches it from SettDoc.</p>
            <Callout title="Notion Content Is Unchanged" tone="neutral">
              Removing this project only stops SettDoc synchronization. Nothing is deleted from
              Notion.
            </Callout>
          </div>
        ) : null}

        {isChoosing ? (
          <section className="dn-remove-project__decision">
            <Callout title="Notion Content Is Unchanged" tone="neutral">
              Removing this project never deletes Notion pages or remote content.
            </Callout>
            <fieldset className="dn-remove-project__choice-group" disabled={isPending}>
              <legend className="dn-remove-project__choice-label">Select local mirror action</legend>
              <div className="dn-remove-project__choices">
              <label className="dn-remove-project__choice dn-remove-project__safe-choice">
                <input
                  aria-label="Keep Local Files"
                  checked={effectiveChoice === "keep"}
                  name="remove-project-local-files"
                  type="radio"
                  value="keep"
                  onChange={() => setLocalFilesChoice("keep")}
                />
                <div>
                  <header>
                    <h3>Keep Local Files</h3>
                    <StatusBadge tone="active">Recommended</StatusBadge>
                  </header>
                  <p>Remove the SettDoc project configuration and leave the entire folder in place.</p>
                </div>
              </label>
              <label className="dn-remove-project__choice dn-remove-project__destructive-choice">
                <input
                  aria-label="Delete Local Files"
                  disabled={!deletionAvailable}
                  checked={effectiveChoice === "deleteManaged"}
                  name="remove-project-local-files"
                  type="radio"
                  value="deleteManaged"
                  onChange={() => setLocalFilesChoice("deleteManaged")}
                />
                <div>
                  <header>
                    <h3>Delete Local Files</h3>
                    <StatusBadge tone="error">Destructive Action</StatusBadge>
                  </header>
                  <p>
                    Delete files managed by SettDoc. Modified or unmanaged files remain protected.
                    This action cannot be undone.
                  </p>
                  {!deletionAvailable ? <p>Managed-file deletion is not available in this version.</p> : null}
                </div>
              </label>
              </div>
            </fieldset>
          </section>
        ) : null}

        {isDeleting ? (
          <Callout title="Deleting SettDoc Files…" tone="attention">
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
            SettDoc-managed files were removed. Protected local files, if any, remain in the
            project folder.
          </Callout>
        ) : null}

        {snapshot.phase === "failure" ? (
          <Callout title="Project Was Not Removed" tone="error">
            The project is still registered. Some managed files may already have been removed. Cancel and try again later.
          </Callout>
        ) : null}
      </div>
    </DialogShell>
  );
}

export function RemoveProjectController({ service, onCancel, onRemoved }: {
  service: RemoveProjectService;
  onCancel: () => void;
  onRemoved?: () => void;
}) {
  const { snapshot, error, retry, loading } = useFrontendState(service);
  const actions = useInteraction();
  if (!snapshot || loading) return <LoadingSurface title="Remove Project" error={error} retry={retry} dialog onDismiss={onCancel} />;
  return <RemoveProject snapshot={snapshot} onCancel={onCancel} onRemoved={onRemoved}
    pending={actions.pending.size > 0} feedback={actions.feedback}
    onIntent={(intent) => void actions.run("remove", "Remove project", () => service.perform(intent))} />;
}
