import type {
  AddProjectIntent,
  AddProjectService,
  AddProjectSnapshot,
} from "./add-project.types";

export type DesktopAddProjectApi = NonNullable<Window["docnest"]>["addProject"];

export function mapDesktopAddProjectSnapshot(
  snapshot: DocNestDesktopAddProjectSnapshot,
): AddProjectSnapshot {
  return {
    phase: snapshot.phase,
    notionRootUrl: snapshot.notionRootUrl,
    connection: snapshot.connection,
    destination: {
      status: snapshot.destination.status,
      ...(snapshot.destination.path !== null
        ? { path: snapshot.destination.path }
        : {}),
    },
    failure: snapshot.failure === null
      ? undefined
      : (snapshot.failure.kind === "unavailableRoot" || snapshot.failure.kind === "destinationUnavailable")
        ? { kind: snapshot.failure.kind }
        : {
            kind: snapshot.failure.kind,
            existingProjectTitle: snapshot.failure.existingProjectTitle,
            existingProjectKey: snapshot.failure.existingProjectKey,
          },
    resolved: snapshot.resolved === null
      ? undefined
      : {
          pageTitle: snapshot.resolved.pageTitle,
          mirrorFolderName: snapshot.resolved.mirrorFolderName,
        },
  };
}

export function createAddProjectLiveService(api: DesktopAddProjectApi): AddProjectService {
  let pending = false;
  let cachedSnapshot: AddProjectSnapshot | null = null;
  const listeners = new Set<Parameters<AddProjectService["subscribe"]>[0]>();

  function emitSnapshot(snapshot: AddProjectSnapshot) {
    const event = { type: "snapshotChanged", snapshot } as const;
    for (const listener of listeners) listener(event);
  }

  async function storeDesktopSnapshot(
    desktopSnapshot: Promise<DocNestDesktopAddProjectSnapshot>,
  ) {
    cachedSnapshot = mapDesktopAddProjectSnapshot(await desktopSnapshot);
    return cachedSnapshot;
  }

  return {
    async getSnapshot() {
      return storeDesktopSnapshot(api.getSnapshot());
    },

    async perform(intent: AddProjectIntent) {
      if (pending) return;
      pending = true;
      const previous = cachedSnapshot;
      try {
        switch (intent.type) {
          case "validateRoot": {
            if (cachedSnapshot === null) {
              cachedSnapshot = mapDesktopAddProjectSnapshot(await api.getSnapshot());
            }
            cachedSnapshot = {
              ...cachedSnapshot,
              phase: "validating",
              notionRootUrl: intent.notionRootUrl,
              failure: undefined,
              resolved: undefined,
            };
            emitSnapshot(cachedSnapshot);

            const finalSnapshot = await storeDesktopSnapshot(api.perform({
              type: "validateRoot",
              notionRootUrl: intent.notionRootUrl,
            }));
            emitSnapshot(finalSnapshot);
            return;
          }
          case "chooseDestination": {
            const finalSnapshot = await storeDesktopSnapshot(api.perform({
              type: "chooseDestination",
            }));
            emitSnapshot(finalSnapshot);
            return;
          }
          case "addProject": {
            const finalSnapshot = await storeDesktopSnapshot(api.perform({
              type: "registerValidatedProject",
              notionRootUrl: intent.notionRootUrl,
              firstSync: intent.firstSync,
            }));
            emitSnapshot(finalSnapshot);
            return;
          }
          case "openExistingProject":
          case "openSettings":
            return;
        }
      } catch (error) {
        cachedSnapshot = await api.getSnapshot().then(mapDesktopAddProjectSnapshot).catch(() => previous);
        if (cachedSnapshot) emitSnapshot(cachedSnapshot);
        throw error;
      } finally { pending = false; }
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
