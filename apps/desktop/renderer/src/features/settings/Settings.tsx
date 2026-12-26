/*
 * Purpose: Presents settings behavior and translates user interaction through the renderer's typed service boundary.
 * Used by:
 *   - apps/desktop/renderer/src/app/routine-feedback.test.tsx
 *   - apps/desktop/renderer/src/components/page-reveal.test.tsx
 *   - apps/desktop/renderer/src/features/settings/SettingsController.tsx
 *   - apps/desktop/renderer/src/features/settings/index.ts
 *   - apps/desktop/renderer/src/features/settings/settings-updates.test.tsx
 *   - apps/desktop/renderer/src/features/settings/settings.test.tsx
 *   - tests/appearance/fixtures.tsx
 *   - tests/appearance/ui-integrate-01-fixture.tsx
 *   - tests/appearance/ui-recovery-01-fixture.tsx
 */
import type { ActionFeedbackState } from "../../components";
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  ActionFeedback,
  Button,
  Callout,
  MainWindowShell,
  LoadFeedback,
  Panel,
  PathRow,
  StatusBadge,
  type StatusTone,
} from "../../components";
import type {
  SettingsBackgroundStatus,
  SettingsConnectionStatus,
  SettingsIntent,
  SettingsSnapshot,
  SettingsStorageStatus,
  SettingsUpdateStatus,
} from "./settings.types";
import "./settings.css";

interface StatusPresentation {
  label: string;
  tone: StatusTone;
}

const connectionPresentation: Record<SettingsConnectionStatus, StatusPresentation> = {
  connected: { label: "Connected", tone: "success" },
  disconnected: { label: "Disconnected", tone: "error" },
  validating: { label: "Validating…", tone: "active" },
};

const storagePresentation: Record<SettingsStorageStatus, StatusPresentation> = {
  available: { label: "Available", tone: "success" },
  unavailable: { label: "Storage Unavailable", tone: "error" },
};

const backgroundPresentation: Record<SettingsBackgroundStatus, StatusPresentation> = {
  running: { label: "Running", tone: "success" },
  paused: { label: "Paused", tone: "neutral" },
  unableToStart: { label: "Unable to Start", tone: "error" },
};

const updatePresentation: Record<SettingsUpdateStatus, StatusPresentation> = {
  notChecked: { label: "Not checked", tone: "neutral" },
  checking: { label: "Checking", tone: "neutral" },
  upToDate: { label: "Up to date", tone: "neutral" },
  available: { label: "Update available", tone: "attention" },
  failed: { label: "Unable to check", tone: "error" },
};

export interface SettingsProps {
  feedback?: ActionFeedbackState | null;
  pending?: ReadonlySet<string>;
  snapshot: SettingsSnapshot | null;
  loadError?: boolean;
  onRetry?: () => void;
  onBack: () => void;
  onIntent: (intent: SettingsIntent) => void | Promise<boolean | void>;
}

export function Settings({ pending = new Set(), feedback, onBack, onIntent, snapshot, loadError = false, onRetry }: SettingsProps) {
  return <MainWindowShell className="dn-settings-shell" surface="Settings"
    navigation={<Button size="compact" variant="utility" onClick={onBack}>← Back</Button>}>
    <main className="dn-settings-content" aria-busy={!snapshot && !loadError}>
      {snapshot || feedback ? <ActionFeedback feedback={feedback ?? null} /> : null}
      <header className="dn-settings-heading" role="region" aria-label="Settings preferences">
        <div><p className="dn-settings-eyebrow">Preferences</p><h1 className="dn-type-title-large">Settings</h1></div>
        <p>Manage each part of SettDoc independently.</p>
      </header>
      {snapshot && loadError ? <LoadFeedback label="Settings" error retry={onRetry ?? (() => {})} /> : null}
      {snapshot ? <SettingsFields snapshot={snapshot} pending={pending} feedback={feedback} onIntent={onIntent} />
        : loadError ? <div role="alert"><p>Settings could not be loaded. Try again.</p><Button onClick={onRetry}>Try Again</Button></div>
        : <p role="status">Reading settings…</p>}
    </main>
  </MainWindowShell>;
}

// Service subscriptions and asynchronous updates belong to this component lifecycle, including
// navigation away from the current surface.
function SettingsFields({ pending = new Set(), feedback, onIntent, snapshot }: Omit<SettingsProps, "snapshot" | "onBack"> & { snapshot: SettingsSnapshot }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);
  const [tokenError, setTokenError] = useState(false);
  const busy = (type: string) => pending.has(`:${["pauseAll", "resumeAll"].includes(type) ? "globalPause" : type}`);
  const [token, setToken] = useState("");
  const connection = connectionPresentation[snapshot.connection.status];
  const storage = storagePresentation[snapshot.storage.status];
  const background = backgroundPresentation[snapshot.background.status];
  const updates = updatePresentation[snapshot.updates.status];
  const isValidating = snapshot.connection.status === "validating" || busy("validateToken");

  useEffect(() => {
    if (!isValidating && ((feedback?.error && feedback.message.startsWith("Validate token")) || snapshot.connection.validation === "invalidReplacement")) inputRef.current?.focus();
  }, [feedback?.error, isValidating, snapshot.connection.validation]);

  const submitToken = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const replacement = token.trim();
    if (!replacement) { setTokenError(true); return; }
    if (isValidating || submitting.current) return;
    submitting.current = true;
    setTokenError(false);
    try { if (await onIntent({ type: "validateToken", token: replacement }) === true) setToken(""); }
    finally { submitting.current = false; }
  };

  return (
        <div className="dn-settings-groups dn-page-reveal">
          <Panel
            className="dn-settings-group"
            title="Notion Connection"
            actions={<StatusBadge tone={connection.tone}>{connection.label}</StatusBadge>}
          >
            <p className="dn-settings-description">
              Connect SettDoc to the Notion workspace that contains your projects.
            </p>

            {snapshot.connection.workspaceName ? (
              <dl className="dn-settings-values">
                <div>
                  <dt>Workspace</dt>
                  <dd>{snapshot.connection.workspaceName}</dd>
                </div>
              </dl>
            ) : null}

            <form className="dn-settings-token-form" onSubmit={submitToken}>
              <label htmlFor="dn-settings-token">
                {snapshot.connection.status === "disconnected"
                  ? "Notion integration token"
                  : "Replacement token"}
              </label>
              <div className="dn-settings-token-control">
                <input
                  ref={inputRef}
                  id="dn-settings-token"
                  aria-invalid={tokenError || snapshot.connection.validation === "invalidReplacement"}
                  aria-describedby={snapshot.connection.validation === "invalidReplacement" ? "dn-settings-token-help dn-settings-token-error" : "dn-settings-token-help"}
                  autoComplete="off"
                  disabled={isValidating}
                  onChange={(event) => { setToken(event.target.value); setTokenError(false); }}
                  placeholder={
                    snapshot.connection.status === "disconnected"
                      ? "Enter token"
                      : "Enter a new token"
                  }
                  spellCheck={false}
                  type="password"
                  value={token}
                />
                <Button disabled={!token.trim() || isValidating} type="submit" variant="primary">
                  {isValidating
                    ? "Validating…"
                    : snapshot.connection.status === "disconnected"
                      ? "Connect"
                      : "Update Token"}
                </Button>
              </div>
              <span className="dn-settings-help" id="dn-settings-token-help" role={tokenError ? "alert" : undefined}>
                {tokenError ? "Enter a Notion integration token." : "Enter a token to connect. Your token is masked."}
              </span>
            </form>

            {snapshot.connection.validation === "invalidReplacement" ? (
              <div id="dn-settings-token-error"><Callout title="Token Was Not Updated" tone="error">
                The token could not be validated. Check the token and page access, then try again. Any existing connection is retained.
              </Callout></div>
            ) : null}

            {snapshot.connection.hasInaccessibleProjects ? (
              <Callout title="Some Projects Are Inaccessible">
                Some configured projects cannot currently be reached in Notion. Their existing
                local files are preserved.
              </Callout>
            ) : null}
          </Panel>

          <Panel
            className="dn-settings-group"
            title="Main Storage"
            actions={<StatusBadge tone={storage.tone}>{storage.label}</StatusBadge>}
          >
            <p className="dn-settings-description">
              All project folders are kept under this shared main folder.
            </p>
            <PathRow
              label="Main storage path"
              path={snapshot.storage.mainFolderPath}
              copyPending={busy("copyStoragePath")}
              onCopy={snapshot.storage.mainFolderPath === "Not configured" ? undefined : () => onIntent({ type: "copyStoragePath" })}
            />
            <div className="dn-settings-actions">
              <Button disabled={busy("changeStorageLocation")} onClick={() => onIntent({ type: "changeStorageLocation" })}>
                {busy("changeStorageLocation") ? "Choosing Folder…" : "Change Storage Location"}
              </Button>
            </div>
            {snapshot.storage.status === "unavailable" ? (
              <Callout title="Storage Unavailable" tone="error">
                The selected main folder cannot be reached. Your configured path is retained.
              </Callout>
            ) : null}
          </Panel>

          <Panel
            className="dn-settings-group"
            title="Background and Startup"
            actions={<StatusBadge tone={background.tone}>{background.label}</StatusBadge>}
          >
            <p className="dn-settings-description">
              Control automatic work and whether SettDoc starts when you sign in.
            </p>
            <label className="dn-settings-checkbox">
              <input
                disabled={busy("setStartAtLogin")}
                checked={snapshot.background.startAtLogin}
                onChange={(event) =>
                  onIntent({ type: "setStartAtLogin", enabled: event.target.checked })
                }
                type="checkbox"
              />
              <span>
                <strong>Start at Login</strong>
                <small>Open SettDoc automatically after you sign in to this Mac.</small>
              </span>
            </label>
            <div className="dn-settings-action-row">
              <div>
                <strong>
                  {snapshot.background.status === "paused"
                    ? "Automatic work is paused"
                    : "Automatic work is enabled"}
                </strong>
                <p>Pausing affects future automatic work. Active work continues.</p>
              </div>
              <Button
                disabled={busy("pauseAll")}
                onClick={() =>
                  onIntent({
                    type:
                      snapshot.background.status === "running" ? "pauseAll" : "resumeAll",
                  })
                }
              >
                {busy("pauseAll") ? "Saving…" : snapshot.background.status === "running" ? "Pause All" : "Resume All"}
              </Button>
            </div>
            {snapshot.background.status === "unableToStart" ? (
              <Callout title="Background Work Unable to Start" tone="error">
                Automatic work could not start. Other settings remain available.
              </Callout>
            ) : null}
          </Panel>

          <Panel
            className="dn-settings-group"
            title="Updates"
            actions={<span aria-live="polite"><StatusBadge tone={updates.tone}>{updates.label}</StatusBadge></span>}
          >
            <p className="dn-settings-description">
              Download updates from GitHub and install them manually.
            </p>
            <dl className="dn-settings-values dn-settings-values--versions">
              <div>
                <dt>Current version</dt>
                <dd className="dn-type-data">{snapshot.updates.currentVersion}</dd>
              </div>
              {snapshot.updates.availableVersion ? (
                <div>
                  <dt>Latest version</dt>
                  <dd className="dn-type-data">{snapshot.updates.availableVersion}</dd>
                </div>
              ) : null}
            </dl>
            <div className="dn-settings-actions" aria-live="polite">
              <Button disabled={snapshot.updates.status === "checking" || pending?.has(":checkForUpdates")}
                onClick={() => onIntent({ type: "checkForUpdates" })}>Check for Updates</Button>
              {snapshot.updates.status === "available" && snapshot.updates.downloadAvailable ? (
                <Button variant="primary" onClick={() => onIntent({ type: "downloadUpdate" })}>Download Update</Button>
              ) : null}
              {snapshot.updates.releaseUrl ? (
                <Button onClick={() => onIntent({ type: "reviewUpdate" })}>Release Notes</Button>
              ) : null}
            </div>
            {snapshot.updates.status === "available" && !snapshot.updates.downloadAvailable ? (
              <p className="dn-settings-description">No compatible macOS ARM64 installer is available for this release.</p>
            ) : null}
            {snapshot.updates.status === "failed" ? (
              <Callout title="Could Not Check for Updates" tone="error">
                The update check did not complete. Your current version is unchanged.
              </Callout>
            ) : null}
          </Panel>
        </div>
  );
}
