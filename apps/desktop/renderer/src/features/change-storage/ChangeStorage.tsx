/*
 * Purpose: Presents change storage behavior and translates user interaction through the renderer's typed service boundary.
 * Used by:
 *   - apps/desktop/renderer/src/components/page-reveal.test.tsx
 *   - apps/desktop/renderer/src/features/change-storage/ChangeStorageController.tsx
 *   - apps/desktop/renderer/src/features/change-storage/change-storage.test.tsx
 *   - apps/desktop/renderer/src/features/change-storage/index.ts
 *   - tests/appearance/fixtures.tsx
 */
import type { ActionFeedbackState } from "../../components";
import { ActionFeedback } from "../../components";
import { useState } from "react";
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
  pending?: boolean;
  feedback?: ActionFeedbackState | null;
  snapshot: ChangeStorageSnapshot;
  onRefresh?: () => void;
  onCancel: () => void;
  onIntent: (intent: ChangeStorageIntent) => void;
}

export function ChangeStorage({ pending = false, feedback, snapshot, onRefresh, onCancel, onIntent }: ChangeStorageProps) {
  const [preferredStrategy, setPreferredStrategy] = useState<"move" | "fresh">(
    snapshot.phase === "creatingFresh" ||
      snapshot.phase === "createdFresh" ||
      snapshot.phase === "originalUnavailable"
      ? "fresh"
      : "move",
  );
  const isActive = pending || snapshot.phase === "moving" || snapshot.phase === "creatingFresh";
  const isSuccess = snapshot.phase === "moved" || snapshot.phase === "createdFresh";
  const canMove = !snapshot.recoveryRequired && snapshot.phase !== "invalidDestination" && snapshot.phase !== "originalUnavailable" && !isActive && !isSuccess;
  const canCreateFresh = !snapshot.recoveryRequired && snapshot.phase !== "invalidDestination" && !isActive && !isSuccess;
  const selectedStrategy = preferredStrategy === "move" && canMove
    ? "move"
    : preferredStrategy === "fresh" && canCreateFresh
      ? "fresh"
      : canMove
        ? "move"
        : canCreateFresh
          ? "fresh"
          : preferredStrategy;
  const canConfirm = selectedStrategy === "move" ? canMove : canCreateFresh;

  return (
    <DialogShell
      open
      title={
        <>
          <span aria-hidden="true">Change Storage Location</span>
          <span className="dn-change-storage__accessible-title">Change Main Storage</span>
        </>
      }
      description="Choose how SettDoc should use the validated new main folder."
      onDismiss={isActive ? undefined : onCancel}
      actions={
        <>
          <Button disabled={isActive} onClick={onCancel}>{isSuccess ? "Done" : "Cancel"}</Button>
          <div className="dn-change-storage__action-group">
            {!isSuccess ? (
              <Button
                disabled={!canConfirm}
                variant="primary"
                onClick={() => onIntent({
                  type: selectedStrategy === "move"
                    ? "moveExistingMirrors"
                    : "createFreshMirrors",
                })}
              >
                {snapshot.phase === "moving"
                  ? "Moving…"
                  : snapshot.phase === "creatingFresh"
                    ? "Creating…"
                    : selectedStrategy === "move"
                      ? "Move Existing Mirrors"
                      : "Create Fresh Mirrors"}
              </Button>
            ) : null}
          </div>
        </>
      }
    >
      <div className="dn-change-storage">
        <ActionFeedback feedback={feedback ?? null} />
        {feedback?.error && onRefresh ? <Button disabled={pending} onClick={onRefresh}>Check Storage State</Button> : null}
        <StatusBadge tone={snapshot.recoveryRequired ? "attention" : "success"}>{snapshot.recoveryRequired ? "Recovery Required" : snapshot.phase === "invalidDestination" ? "Folder Unavailable" : "Validated & Writable"}</StatusBadge>

        <div className="dn-change-storage__paths">
          <div>
            <span>{snapshot.recoveryRequired ? "Original main folder" : "Current main folder · Current destination"}</span>
            <PathRow label={snapshot.recoveryRequired ? "Original main folder" : "Current main folder"} path={snapshot.currentPath} />
          </div>
          <div className="dn-change-storage__path-connector" aria-hidden="true">
            <span /> ↓ Relocating mirror pool <span />
          </div>
          <div>
            <span>{snapshot.recoveryRequired ? "Migration destination" : "New main folder · Target selected"}</span>
            <PathRow label={snapshot.recoveryRequired ? "Migration destination" : "New main folder"} path={snapshot.newPath} />
          </div>
        </div>

        {!isSuccess ? (
          <fieldset className="dn-change-storage__strategy">
            <legend className="dn-change-storage__strategy-label">Storage migration policy</legend>
            <div className="dn-change-storage__choices">
              <label className="dn-change-storage__choice dn-change-storage__choice--recommended">
                <input
                  aria-label="Move Existing Mirrors"
                  checked={selectedStrategy === "move"}
                  disabled={!canMove}
                  name="change-storage-strategy"
                  type="radio"
                  value="move"
                  onChange={() => setPreferredStrategy("move")}
                />
                <div>
                  <header>
                    <h3>Move Existing Mirrors</h3>
                    <StatusBadge tone="active">Safe &amp; Recommended</StatusBadge>
                  </header>
                  <p>Move current project mirrors to the new shared main folder.</p>
                  <small>Original path remains active until the move completes.</small>
                </div>
              </label>
              <label className="dn-change-storage__choice">
                <input
                  aria-label="Create Fresh Mirrors"
                  checked={selectedStrategy === "fresh"}
                  disabled={!canCreateFresh}
                  name="change-storage-strategy"
                  type="radio"
                  value="fresh"
                  onChange={() => setPreferredStrategy("fresh")}
                />
                <div>
                  <h3>Create Fresh Mirrors</h3>
                  <p>Create new mirrors in the selected folder and keep the existing folder unchanged.</p>
                  <small>Previous files stay at the original path.</small>
                </div>
              </label>
            </div>
          </fieldset>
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
            The selected folder cannot be used. Cancel and choose another folder. The original destination remains active.
          </Callout>
        ) : null}

        {snapshot.phase === "originalUnavailable" ? (
          <Callout title="Original Volume Unavailable" tone="error">
            Existing mirrors cannot be moved while the original volume is unavailable. The
            configured destination has not changed.
          </Callout>
        ) : null}

        {snapshot.phase === "failure" ? (
          <Callout title={snapshot.recoveryRequired ? "Storage Recovery Required" : "Storage Location Was Not Changed"} tone="error">
            {snapshot.recoveryRequired
              ? "The storage migration could not be safely reconciled. Sync remains blocked to protect your files. Check both displayed folders before restarting SettDoc."
              : "The operation could not be completed. Try again or cancel to choose another folder. The original destination remains active."}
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

        {!isSuccess ? (
          <p className="dn-change-storage__safety">
            <span aria-hidden="true">◇</span>
            Local modifications remain protected while SettDoc coordinates active writes.
          </p>
        ) : null}
      </div>
    </DialogShell>
  );
}
