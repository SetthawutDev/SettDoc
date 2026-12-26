/*
 * Purpose: Adapts the approved desktop bridge into remove project view state and user actions; privileged work stays behind IPC.
 * Used by:
 *   - apps/desktop/renderer/src/features/remove-project/index.ts
 *   - apps/desktop/renderer/src/features/remove-project/remove-project.live.test.ts
 */
import type { RemoveProjectService, RemoveProjectSnapshot } from "./remove-project.types";

export function createRemoveProjectLiveService(
  projectKey: string,
  projectDetailsApi: NonNullable<Window["docnest"]>["projectDetails"],
): RemoveProjectService {
  let snapshot: RemoveProjectSnapshot | null = null;
  let loading: Promise<RemoveProjectSnapshot> | null = null;
  let removing = false;
  const listeners = new Set<Parameters<RemoveProjectService["subscribe"]>[0]>();

  async function getSnapshot() {
    if (snapshot) return snapshot;
    loading ??= projectDetailsApi.getSnapshot(projectKey).then((details) => {
      snapshot = {
        projectName: details.title,
        localPath: details.localPath ?? "Not configured",
        phase: "confirm",
        managedDeletionAvailable: true,
      };
      return snapshot;
    }).catch((error) => { loading = null; throw error; });
    return loading;
  }

  function setPhase(phase: RemoveProjectSnapshot["phase"]) {
    if (!snapshot) return;
    snapshot = { ...snapshot, phase, pending: ["keptFiles", "deletedManagedFiles", "failure"].includes(phase) ? false : snapshot.pending };
    for (const listener of listeners) listener({ type: "snapshotChanged", snapshot });
  }

  return {
    getSnapshot,
    async perform(intent) {
      await getSnapshot();
      if (removing || (snapshot?.phase === "keptFiles" || snapshot?.phase === "deletedManagedFiles")) return;
      if (intent.type === "continue") {
        if (snapshot?.phase === "confirm") setPhase("chooseFiles");
        return;
      }
      if (snapshot?.phase !== "chooseFiles") return;
      removing = true;
      snapshot = { ...snapshot, pending: true };
      setPhase(intent.localFiles === "deleteManaged" ? "deleting" : "chooseFiles");
      try {
        const result = await projectDetailsApi.perform(projectKey, { type: intent.localFiles === "keep" ? "removeProjectKeepLocal" : "removeProjectDeleteManaged" });
        setPhase("status" in result && result.status === "removed" ? intent.localFiles === "keep" ? "keptFiles" : "deletedManagedFiles" : "failure");
      } catch {
        setPhase("failure");
      } finally {
        removing = false;
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
