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
        managedDeletionAvailable: false,
      };
      return snapshot;
    });
    return loading;
  }

  function setPhase(phase: RemoveProjectSnapshot["phase"]) {
    if (!snapshot) return;
    snapshot = { ...snapshot, phase };
    for (const listener of listeners) listener({ type: "snapshotChanged", snapshot });
  }

  return {
    getSnapshot,
    async perform(intent) {
      await getSnapshot();
      if (removing || snapshot?.phase === "keptFiles") return;
      if (intent.type === "continue") {
        if (snapshot?.phase === "confirm") setPhase("chooseFiles");
        return;
      }
      if (intent.localFiles !== "keep") {
        setPhase("failure");
        return;
      }
      if (snapshot?.phase !== "chooseFiles") return;
      removing = true;
      try {
        const result = await projectDetailsApi.perform(projectKey, { type: "removeProjectKeepLocal" });
        setPhase("status" in result && result.status === "removed" ? "keptFiles" : "failure");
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
