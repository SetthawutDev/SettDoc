import { useRef, useState } from "react";

/** Presentation-only pending guards. Keys never contain form values or credentials. */
export function useInteraction() {
  const active = useRef(new Set<string>());
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [feedback, setFeedback] = useState<{ message: string; error?: boolean } | null>(null);

  async function run(key: string, label: string, action: () => Promise<void>, success?: string) {
    if (active.current.has(key)) return;
    active.current.add(key);
    setPending(new Set(active.current));
    setFeedback({ message: `${label}…` });
    try {
      await action();
      setFeedback(success ? { message: success } : null);
      return true;
    } catch {
      setFeedback({ error: true, message: `${label} could not be completed. Check the current state and try again.` });
      return false;
    } finally {
      active.current.delete(key);
      setPending(new Set(active.current));
    }
  }

  return { run, pending, feedback };
}

export function interactionKey(intent: { type: string; projectKey?: string; nodeKey?: string }) {
  const group = ["syncProject", "retryProject", "retryRun"].includes(intent.type) ? "sync"
    : ["pauseProject", "resumeProject"].includes(intent.type) ? "pause"
    : ["pauseAll", "resumeAll"].includes(intent.type) ? "globalPause" : intent.type;
  return `${intent.projectKey ?? intent.nodeKey ?? ""}:${group}`;
}

export const actionLabels: Record<string, string> = {
  copyPath: "Copy path", copyStoragePath: "Copy path", openFolder: "Open folder",
  revealFile: "Reveal file", pauseProject: "Pause project", resumeProject: "Resume project",
  syncProject: "Start sync", syncAll: "Sync all", retryProject: "Retry sync",
  cancelRun: "Cancel sync", retryRun: "Retry sync", validateToken: "Validate token",
  changeStorageLocation: "Choose storage location", setStartAtLogin: "Save startup setting",
  pauseAll: "Pause automatic work", resumeAll: "Resume automatic work",
};
export const actionSuccess: Record<string, string> = {
  copyPath: "Path copied.", copyStoragePath: "Path copied.",
  pauseProject: "Project paused.", resumeProject: "Project resumed.",
  setStartAtLogin: "Startup setting saved.", pauseAll: "Automatic work paused.", resumeAll: "Automatic work resumed.",
};
