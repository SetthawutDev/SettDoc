/*
 * Purpose: Manages interaction across React renders, including the owning component's lifecycle.
 * Used by:
 *   - apps/desktop/renderer/src/app/DocNestApp.tsx
 *   - apps/desktop/renderer/src/components/SyncScheduleCountdown.tsx
 *   - apps/desktop/renderer/src/services/index.ts
 *   - apps/desktop/renderer/src/services/useInteraction.test.tsx
 */
import { useCallback, useRef, useState } from "react";
import type { ActionFeedbackState } from "../components/ActionFeedback";
import { SyncCommandRejection } from "./sync-recovery";
import { hasRecoveredSync, type SyncFeedbackAttempt, type SyncFeedbackProject } from "./sync-feedback";

interface FeedbackOptions { announcePendingOnly?: boolean; recovery?: SyncFeedbackAttempt }
interface OwnedFeedback { owner: string; attempt: number; value: ActionFeedbackState; recovery?: SyncFeedbackAttempt }
export type Interaction = ReturnType<typeof useInteraction>;

const routineActions = new Set([
  "syncProject", "syncAll", "retryProject", "retryRun", "cancelRun",
  "pauseProject", "resumeProject", "pauseAll", "resumeAll", "setStartAtLogin",
  "copyPath", "copyStoragePath", "openFolder", "revealFile",
  "checkForUpdates", "downloadUpdate", "reviewUpdate",
]);

export function actionFeedbackOptions(intent: { type: string }): FeedbackOptions {
  return { announcePendingOnly: routineActions.has(intent.type) };
}

/** Presentation-only pending guards. Keys never contain form values or credentials. */
export function useInteraction() {
  const active = useRef(new Set<string>());
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [feedback, setFeedback] = useState<OwnedFeedback | null>(null);
  const currentFeedback = useRef<OwnedFeedback | null>(null);
  const sequence = useRef(0);
  const observedProjects = useRef<readonly SyncFeedbackProject[]>([]);
  const updateFeedback = useCallback((update: (current: OwnedFeedback | null) => OwnedFeedback | null) => {
    const next = update(currentFeedback.current);
    if (next !== currentFeedback.current) { currentFeedback.current = next; setFeedback(next); }
  }, []);
  const reconcileSync = useCallback((projects: readonly SyncFeedbackProject[]) => {
    observedProjects.current = projects;
    updateFeedback(current => current?.value.error && current.recovery && hasRecoveredSync(current.recovery, projects) ? null : current);
  }, [updateFeedback]);

  async function run(key: string, label: string, action: () => Promise<void>, success?: string, options: FeedbackOptions = {}) {
    if (active.current.has(key)) return;
    const attempt = ++sequence.current;
    const previousError = currentFeedback.current?.owner === key && currentFeedback.current.value.error ? currentFeedback.current : null;
    active.current.add(key);
    setPending(new Set(active.current));
    // Only retrying the owning action may replace an existing error with pending feedback.
    updateFeedback((current) => current?.value.error && current.owner !== key ? current : {
      owner: key, attempt, value: { message: `${label}…`, announcementOnly: options.announcePendingOnly },
    });
    try {
      await action();
      // A concurrent action may now own the feedback, including an important error.
      updateFeedback((current) => {
        if (current && (current.owner !== key || current.attempt !== attempt)) return current;
        if (previousError && options.recovery && !hasRecoveredSync(options.recovery, observedProjects.current)) {
          return { ...previousError, recovery: { ...options.recovery, allowAutomatic: previousError.recovery?.allowAutomatic } };
        }
        return success ? { owner: key, attempt, value: { message: success } } : null;
      });
      return true;
    } catch (error) {
      const recovery = options.recovery ? { ...options.recovery, failedAt: Date.now(), allowAutomatic: !(error instanceof SyncCommandRejection) } : undefined;
      updateFeedback(current => {
        if (current?.value.error && current.attempt > attempt) return current;
        if (recovery && hasRecoveredSync(recovery, observedProjects.current)) {
          return current?.owner === key && current.attempt === attempt ? null : current;
        }
        return { owner: key, attempt, recovery, value: { error: true, message: error instanceof SyncCommandRejection
          ? error.message : `${label} could not be completed. Check the current state and try again.` } };
      });
      return false;
    } finally {
      active.current.delete(key);
      setPending(new Set(active.current));
    }
  }

  return { run, pending, feedback: feedback?.value ?? null, feedbackOwner: feedback?.owner, reconcileSync };
}

export function interactionKey(intent: { type: string; projectKey?: string; nodeKey?: string }) {
  const group = ["syncProject", "retryProject", "retryRun"].includes(intent.type) ? "sync"
    : ["pauseProject", "resumeProject"].includes(intent.type) ? "pause"
    : ["pauseAll", "resumeAll"].includes(intent.type) ? "globalPause" : intent.type;
  return `${intent.projectKey ?? intent.nodeKey ?? ""}:${group}`;
}

export const actionLabels: Record<string, string> = {
  checkForUpdates: "Check for updates", downloadUpdate: "Open download page", reviewUpdate: "Open release notes",
  copyPath: "Copy path", copyStoragePath: "Copy path", openFolder: "Open folder",
  revealFile: "Reveal file", pauseProject: "Pause project", resumeProject: "Resume project",
  syncProject: "Start sync", syncAll: "Sync all", retryProject: "Retry sync",
  cancelRun: "Cancel sync", retryRun: "Retry sync", validateToken: "Validate token",
  changeStorageLocation: "Choose storage location", setStartAtLogin: "Save startup setting",
  pauseAll: "Pause automatic work", resumeAll: "Resume automatic work",
};
export const actionSuccess: Record<string, string> = {};
