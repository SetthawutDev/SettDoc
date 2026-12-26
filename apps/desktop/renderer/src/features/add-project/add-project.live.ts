/*
 * Purpose: Adapts the approved desktop bridge into add project view state and user actions; privileged work stays behind IPC.
 * Used by:
 *   - apps/desktop/renderer/src/app/interaction-hardening.test.tsx
 *   - apps/desktop/renderer/src/features/add-project/add-project.live.test.ts
 *   - apps/desktop/renderer/src/features/add-project/add-project.test.tsx
 *   - apps/desktop/renderer/src/features/add-project/index.ts
 */
import type {
  AddProjectIntent,
  AddProjectService,
  AddProjectSnapshot,
} from "./add-project.types";

export type DesktopAddProjectApi = NonNullable<Window["docnest"]>["addProject"];

export function mapDesktopAddProjectSnapshot(
  snapshot: DocNestDesktopAddProjectSnapshot,
): AddProjectSnapshot {
  const progress = snapshot.validationProgress;
  const validationProgress = progress && ["root", "registry", "destination"].includes(progress.stage)
    ? { stage: progress.stage, waitingUntil: typeof progress.waitingUntil === "number" && Number.isFinite(progress.waitingUntil) ? progress.waitingUntil : null }
    : undefined;
  return {
    phase: validationProgress ? "validating" : snapshot.phase,
    notionRootUrl: snapshot.notionRootUrl,
    ...(validationProgress ? { validationProgress } : {}),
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
  let pollingTimer: ReturnType<typeof setTimeout> | undefined;
  let pollingVersion = 0;
  let validationUrl: string | null = null;

  function stopPolling() {
    clearTimeout(pollingTimer);
    pollingTimer = undefined;
    pollingVersion++;
  }

  function schedulePoll() {
    if (pollingTimer !== undefined || !pending || validationUrl === null || listeners.size === 0) return;
    const version = pollingVersion;
    pollingTimer = setTimeout(async () => {
      pollingTimer = undefined;
      try {
        const desktopSnapshot = await api.getSnapshot();
        // A poll started before completion must never overwrite the final result.
        if (version === pollingVersion && pending && listeners.size > 0
          && desktopSnapshot.notionRootUrl === validationUrl && desktopSnapshot.validationProgress) {
          cachedSnapshot = mapDesktopAddProjectSnapshot(desktopSnapshot);
          emitSnapshot(cachedSnapshot);
        }
      } catch { /* A missed progress update does not fail validation. */ }
      finally { if (version === pollingVersion) schedulePoll(); }
    }, 500);
  }

  async function performWithProgress(command: DocNestDesktopAddProjectCommand & { notionRootUrl: string }) {
    validationUrl = command.notionRootUrl;
    try {
      const result = api.perform(command);
      schedulePoll();
      const desktopSnapshot = await result;
      cachedSnapshot = mapDesktopAddProjectSnapshot(desktopSnapshot);
      return cachedSnapshot;
    } finally {
      validationUrl = null;
      stopPolling();
    }
  }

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
              validationProgress: undefined,
            };
            emitSnapshot(cachedSnapshot);

            const finalSnapshot = await performWithProgress({
              type: "validateRoot",
              notionRootUrl: intent.notionRootUrl,
            });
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
            const finalSnapshot = await performWithProgress({
              type: "registerValidatedProject",
              notionRootUrl: intent.notionRootUrl,
              firstSync: intent.firstSync,
            });
            emitSnapshot(finalSnapshot);
            return;
          }
          case "openExistingProject":
          case "openSettings":
            return;
        }
      } catch (error) {
        const fallback = previous ?? cachedSnapshot;
        cachedSnapshot = await api.getSnapshot().then(mapDesktopAddProjectSnapshot).catch(() => fallback);
        if (cachedSnapshot?.phase === "validating") {
          cachedSnapshot = { ...cachedSnapshot, phase: "validationFailure", validationProgress: undefined,
            resolved: undefined, failure: { kind: "unavailableRoot" } };
        }
        if (cachedSnapshot) emitSnapshot(cachedSnapshot);
        throw error;
      } finally { pending = false; }
    },

    subscribe(listener) {
      listeners.add(listener);
      schedulePoll();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) stopPolling();
      };
    },
  };
}
