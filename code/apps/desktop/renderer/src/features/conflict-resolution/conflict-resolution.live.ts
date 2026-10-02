import type { ConflictResolutionService, ConflictResolutionSnapshot } from "./conflict-resolution.types";

export function createConflictResolutionLiveService(
  projectKey: string,
  api: DocNestDesktopConflictsApi,
  onClose: () => void,
): ConflictResolutionService {
  let displayed: DocNestDesktopConflict | null = null;
  let snapshot: ConflictResolutionSnapshot | null = null;
  let pending = false;
  let closed = false;
  const listeners = new Set<Parameters<ConflictResolutionService["subscribe"]>[0]>();

  function publish(phase: ConflictResolutionSnapshot["phase"], failure = false) {
    if (!displayed) return;
    // Explicit projection keeps the opaque descriptor out of the view snapshot.
    snapshot = { projectName: displayed.projectName, fileName: displayed.fileName, localPath: displayed.localPath, phase, ...(failure ? { failure: true } : {}) };
    for (const listener of listeners) listener({ type: "snapshotChanged", snapshot });
  }
  function close() {
    if (closed) return;
    closed = true;
    onClose();
  }
  async function load() {
    try {
      const result = await api.getSnapshot(projectKey);
      if (result.status === "ready") {
        displayed = result.conflict;
        if (!displayed) { close(); return null; }
        publish("unresolved");
      } else if (displayed) publish("replacementUnavailable", true);
      else throw new Error("Conflict could not be loaded.");
    } catch (error) {
      if (displayed) publish("replacementUnavailable", true);
      else throw error;
    }
    return snapshot;
  }
  return {
    getSnapshot: load,
    async perform(intent) {
      if (pending || closed || !displayed) return;
      pending = true;
      const action = intent.type === "keepLocal" ? "keep_local" : intent.type === "later" ? "later" : "replace_latest";
      if (action !== "later") publish(action === "keep_local" ? "keepingLocal" : "replacing");
      try {
        const result = await api.perform({ projectKey, descriptor: displayed.descriptor, action });
        if (result.status === "completed") close();
        else if (result.status === "stale") await load();
        else publish(action === "keep_local" || action === "later" ? "unresolved" : "replacementUnavailable", true);
      } catch {
        publish(action === "keep_local" || action === "later" ? "unresolved" : "replacementUnavailable", true);
      } finally { pending = false; }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
