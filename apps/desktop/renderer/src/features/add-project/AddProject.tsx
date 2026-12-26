/*
 * Purpose: Presents add project behavior and translates user interaction through the renderer's typed service boundary.
 * Used by:
 *   - apps/desktop/renderer/src/components/page-reveal.test.tsx
 *   - apps/desktop/renderer/src/features/add-project/AddProjectController.tsx
 *   - apps/desktop/renderer/src/features/add-project/add-project.test.tsx
 *   - apps/desktop/renderer/src/features/add-project/index.ts
 *   - tests/appearance/fixtures.tsx
 */
import type { ActionFeedbackState } from "../../components";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ActionFeedback, Button, Callout, DialogShell, Panel, PathRow } from "../../components";
import type {
  AddProjectFailureKind,
  AddProjectIntent,
  AddProjectSnapshot,
  FirstSyncChoice,
} from "./add-project.types";
import "./add-project.css";
import { ValidationProgress } from "./ValidationProgress";

const failureCopy: Record<
  AddProjectFailureKind,
  { title: string; message: string }
> = {
  unavailableRoot: {
    title: "Notion Page Unavailable",
    message: "Check that the page exists and is accessible with the connected workspace.",
  },
  destinationUnavailable: {
    title: "Destination Unavailable",
    message: "Choose an available, writable main folder and validate again.",
  },
  duplicate: {
    title: "Project Already Added",
    message: "This Notion page is already configured as a SettDoc project.",
  },
};

export interface AddProjectProps {
  snapshot: AddProjectSnapshot;
  registering?: boolean;
  pending?: boolean;
  feedback?: ActionFeedbackState | null;
  onCancel: () => void;
  onIntent: (intent: AddProjectIntent) => void;
}

// Service subscriptions and asynchronous updates belong to this component lifecycle, including
// navigation away from the current surface.
export function AddProject({ onCancel, onIntent, snapshot, registering = false, pending = false, feedback }: AddProjectProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const formId = useId();
  const [notionRootUrl, setNotionRootUrl] = useState(snapshot.notionRootUrl);
  const [invalidUrl, setInvalidUrl] = useState(false);
  const [firstSync, setFirstSync] = useState<FirstSyncChoice>("syncNow");
  const trimmedUrl = notionRootUrl.trim();
  const isValidating = snapshot.phase === "validating";
  const matchesValidatedUrl = trimmedUrl === snapshot.notionRootUrl;
  const isValidated =
    snapshot.phase === "validated" && Boolean(snapshot.resolved) && matchesValidatedUrl;
  const failure =
    snapshot.phase === "validationFailure" && snapshot.failure && matchesValidatedUrl
      ? snapshot.failure
      : undefined;
  const canValidate =
    Boolean(trimmedUrl) &&
    snapshot.connection === "connected" &&
    snapshot.destination.status === "available" &&
    !isValidating && !pending && !registering;
  const destinationPath =
    isValidated && snapshot.resolved && snapshot.destination.path
      ? `${snapshot.destination.path}/${snapshot.resolved.mirrorFolderName}`
      : snapshot.destination.path;

  useEffect(() => {
    if (!pending && (feedback?.error || failure)) inputRef.current?.focus();
  }, [pending, feedback?.error, failure]);

  const submitValidation = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isValidated && !pending && !registering) {
      onIntent({ type: "addProject", notionRootUrl: trimmedUrl, firstSync });
    } else if (canValidate) {
      onIntent({ type: "validateRoot", notionRootUrl: trimmedUrl });
    }
  };

  return (
    <DialogShell
      open
      title="Add Project"
      description="Add one Notion page as a local Markdown project."
      onDismiss={registering ? undefined : onCancel}
      actions={
        <>
          <Button disabled={registering} onClick={onCancel}>Cancel</Button>
          {isValidated ? (
            <Button
              variant="primary"
              disabled={registering || pending}
              form={formId}
              type="submit"
            >
              {registering ? "Adding…" : "Add Project"}
            </Button>
          ) : (
            <Button
              disabled={!canValidate}
              form={formId}
              type="submit"
              variant="primary"
            >
              {isValidating
                ? "Validating…"
                : failure
                  ? "Validate Again"
                  : "Continue"}
            </Button>
          )}
        </>
      }
    >
      <ActionFeedback feedback={feedback ?? null} />
      <form className="dn-add-project" id={formId} onSubmit={submitValidation}>
        {snapshot.connection === "disconnected" ? (
          <Callout
            title="Notion Connection Required"
            action={
              <Button disabled={pending} size="compact" onClick={() => onIntent({ type: "openSettings" })}>
                Open Settings
              </Button>
            }
          >
            Connect SettDoc to Notion before adding a project.
          </Callout>
        ) : null}

        {snapshot.destination.status !== "available" ? (
          <Callout
            tone={snapshot.destination.status === "unavailable" ? "error" : "attention"}
            title={
              snapshot.destination.status === "unavailable"
                ? "Storage Unavailable"
                : "Choose a Main Folder"
            }
            action={
              <Button
                size="compact"
                disabled={pending}
                onClick={() => onIntent({ type: "chooseDestination" })}
              >
                Choose Folder
              </Button>
            }
          >
            Select one writable main folder for all SettDoc projects.
          </Callout>
        ) : null}

        <div className="dn-add-project__field">
          <label htmlFor="dn-add-project-root">Notion root page URL</label>
          <input
            ref={inputRef}
            id="dn-add-project-root"
            aria-invalid={Boolean(failure) || invalidUrl}
            aria-describedby={failure ? "dn-add-project-root-help dn-add-project-root-error" : "dn-add-project-root-help"}
            autoComplete="off"
            disabled={isValidating || pending || registering}
            onChange={(event) => { setNotionRootUrl(event.target.value); setInvalidUrl(false); }}
            onInvalid={() => setInvalidUrl(true)}
            onKeyDown={(event) => {
              if (event.key === "Enter") { event.preventDefault(); event.currentTarget.form?.requestSubmit(); }
            }}
            required
            placeholder="https://www.notion.so/..."
            spellCheck={false}
            type="url"
            value={notionRootUrl}
          />
          <span id="dn-add-project-root-help">{invalidUrl ? "Enter a valid URL, then try again." : "Enter a URL to continue. Use the page that should become the root of this local project."}</span>
        </div>

        {isValidating || registering ? <ValidationProgress details={snapshot.validationProgress} /> : null}

        {destinationPath ? (
          <div className="dn-add-project__destination">
            <span>Destination</span>
            <PathRow label="Destination path" path={destinationPath} />
          </div>
        ) : null}

        {failure ? (
          <div id="dn-add-project-root-error"><Callout
            tone="error"
            title={failureCopy[failure.kind].title}
            action={
              failure.kind === "duplicate" && failure.existingProjectKey ? (
                <Button
                  size="compact"
                  disabled={pending}
                  onClick={() =>
                    onIntent({
                      type: "openExistingProject",
                      projectKey: failure.existingProjectKey as string,
                    })
                  }
                >
                  Open Existing Project
                </Button>
              ) : undefined
            }
          >
            {failureCopy[failure.kind].message}
            {failure.existingProjectTitle ? ` Open ${failure.existingProjectTitle} instead.` : ""}
          </Callout></div>
        ) : null}

        {isValidated && snapshot.resolved ? (
          <>
            <Panel className="dn-add-project__confirmation" title="Ready to Add">
              <dl>
                <div>
                  <dt>Notion page</dt>
                  <dd>{snapshot.resolved.pageTitle}</dd>
                </div>
                <div>
                  <dt>Mirror folder</dt>
                  <dd className="dn-type-data">{snapshot.resolved.mirrorFolderName}</dd>
                </div>
              </dl>
            </Panel>
            <fieldset disabled={pending || registering} className="dn-add-project__sync-choice">
              <legend>First sync</legend>
              <label>
                <input
                  checked={firstSync === "syncNow"}
                  name="first-sync"
                  onChange={() => setFirstSync("syncNow")}
                  type="radio"
                />
                <span>
                  <strong>Sync Now</strong>
                  <small>Start the first sync after adding the project.</small>
                </span>
              </label>
              <label>
                <input
                  checked={firstSync === "syncLater"}
                  name="first-sync"
                  onChange={() => setFirstSync("syncLater")}
                  type="radio"
                />
                <span>
                  <strong>Sync Later</strong>
                  <small>Add the project without starting its first sync.</small>
                </span>
              </label>
            </fieldset>
          </>
        ) : null}
      </form>
    </DialogShell>
  );
}
