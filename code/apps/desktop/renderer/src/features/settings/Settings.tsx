import { useState, type FormEvent } from "react";
import {
  Button,
  Callout,
  MainWindowShell,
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
  upToDate: { label: "No Update Available", tone: "neutral" },
  available: { label: "Update Available", tone: "attention" },
  failed: { label: "Update Check Failed", tone: "error" },
};

export interface SettingsProps {
  snapshot: SettingsSnapshot;
  onBack: () => void;
  onIntent: (intent: SettingsIntent) => void;
}

export function Settings({ onBack, onIntent, snapshot }: SettingsProps) {
  const [token, setToken] = useState("");
  const connection = connectionPresentation[snapshot.connection.status];
  const storage = storagePresentation[snapshot.storage.status];
  const background = backgroundPresentation[snapshot.background.status];
  const updates = updatePresentation[snapshot.updates.status];
  const isValidating = snapshot.connection.status === "validating";

  const submitToken = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const replacement = token.trim();
    if (!replacement || isValidating) {
      return;
    }
    onIntent({ type: "validateToken", token: replacement });
    setToken("");
  };

  return (
    <MainWindowShell
      className="dn-settings-shell"
      surface="Settings"
      navigation={
        <Button size="compact" variant="utility" onClick={onBack}>
          ← Back
        </Button>
      }
    >
      <main className="dn-settings-content">
        <header className="dn-settings-heading">
          <div>
            <p className="dn-settings-eyebrow">Preferences</p>
            <h1 className="dn-type-title-large">Settings</h1>
          </div>
          <p>Manage each part of DocNest independently.</p>
        </header>

        <div className="dn-settings-groups">
          <Panel
            className="dn-settings-group"
            title="Notion Connection"
            actions={<StatusBadge tone={connection.tone}>{connection.label}</StatusBadge>}
          >
            <p className="dn-settings-description">
              Connect DocNest to the Notion workspace that contains your projects.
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
                  id="dn-settings-token"
                  autoComplete="off"
                  disabled={isValidating}
                  onChange={(event) => setToken(event.target.value)}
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
              <span className="dn-settings-help">
                Your token is masked and is only used to validate the connection.
              </span>
            </form>

            {snapshot.connection.validation === "invalidReplacement" ? (
              <Callout title="Token Was Not Updated" tone="error">
                The replacement token could not be validated. The existing connection is still
                available.
              </Callout>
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
              onCopy={() => onIntent({ type: "copyStoragePath" })}
            />
            <div className="dn-settings-actions">
              <Button onClick={() => onIntent({ type: "changeStorageLocation" })}>
                Change Storage Location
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
              Control automatic work and whether DocNest starts when you sign in.
            </p>
            <label className="dn-settings-checkbox">
              <input
                checked={snapshot.background.startAtLogin}
                onChange={(event) =>
                  onIntent({ type: "setStartAtLogin", enabled: event.target.checked })
                }
                type="checkbox"
              />
              <span>
                <strong>Start at Login</strong>
                <small>Open DocNest automatically after you sign in to this Mac.</small>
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
                onClick={() =>
                  onIntent({
                    type:
                      snapshot.background.status === "running" ? "pauseAll" : "resumeAll",
                  })
                }
              >
                {snapshot.background.status === "running" ? "Pause All" : "Resume All"}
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
            actions={<StatusBadge tone={updates.tone}>{updates.label}</StatusBadge>}
          >
            <p className="dn-settings-description">
              Review an available DocNest update before installing it.
            </p>
            <dl className="dn-settings-values dn-settings-values--versions">
              <div>
                <dt>Current version</dt>
                <dd className="dn-type-data">{snapshot.updates.currentVersion}</dd>
              </div>
              {snapshot.updates.availableVersion ? (
                <div>
                  <dt>Available version</dt>
                  <dd className="dn-type-data">{snapshot.updates.availableVersion}</dd>
                </div>
              ) : null}
            </dl>
            {snapshot.updates.status === "available" ? (
              <div className="dn-settings-actions">
                <Button variant="primary" onClick={() => onIntent({ type: "reviewUpdate" })}>
                  Review Update
                </Button>
              </div>
            ) : null}
            {snapshot.updates.status === "failed" ? (
              <Callout title="Could Not Check for Updates" tone="error">
                The update check did not complete. Your current version is unchanged.
              </Callout>
            ) : null}
          </Panel>
        </div>
      </main>
    </MainWindowShell>
  );
}
