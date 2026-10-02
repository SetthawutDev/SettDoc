"use strict";

const path = require("node:path");
const { SyncScheduler } = require("../../../../packages/sync-core/src/sync-scheduler.cjs");
const { SettingsRepository } = require("../../../../packages/storage/src/settings-repository.cjs");
const { createSyncRuntime } = require("./sync-runtime.cjs");

function createDesktopSyncCoordinator(options = {}) {
  if (typeof options.stateDirectory !== "string" || !options.stateDirectory) {
    throw new TypeError("stateDirectory is required.");
  }
  const repository = options.repository ?? new SettingsRepository({ stateDirectory: options.stateDirectory });
  const runtime = options.runtime ?? createSyncRuntime({ stateDirectory: options.stateDirectory, repository });
  const activeRuns = new Map();
  const latestRuns = new Map();

  function executeProject({ projectKey, mode, signal }) {
    const active = activeRuns.get(projectKey);
    if (active) return active.promise;
    const controller = new AbortController();
    const startedAt = new Date().toISOString();
    const abort = () => controller.abort();
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort, { once: true });
    const promise = Promise.resolve().then(async () => {
      try {
        const result = await runtime.runProject({
          projectKey, mode, signal: controller.signal,
          onProgress(progress, effectiveMode) {
            const active = activeRuns.get(projectKey);
            if (active?.controller === controller) {
              active.progress = { ...progress };
              if (["incremental", "refresh_hierarchy", "full"].includes(effectiveMode)) active.mode = effectiveMode;
            }
          },
        });
        let outcome = result.outcome;
        if ((result.mode ?? mode) === "full" && outcome === "success") {
          for (const candidate of result.removalCandidates ?? []) {
            try {
              const removal = await runtime.applyRemovalCandidate(projectKey, candidate);
              if (removal?.status !== "removed") outcome = "partial_success";
            } catch {
              outcome = "partial_success";
            }
          }
        }
        const finalResult = { ...result, outcome, removalCandidates: [], startedAt, completedAt: new Date().toISOString() };
        latestRuns.set(projectKey, finalResult);
        return finalResult;
      } catch (error) {
        latestRuns.set(projectKey, {
          mode,
          outcome: controller.signal.aborted ? "canceled" : "failed",
          startedAt,
          completedAt: new Date().toISOString(),
          summary: { failed: 1 },
          removalCandidates: [],
        });
        throw error;
      } finally {
        signal?.removeEventListener("abort", abort);
        activeRuns.delete(projectKey);
      }
    });
    activeRuns.set(projectKey, {
      controller, promise, mode, cancelRequested: false, startedAt,
      progress: { stage: mode === "incremental" ? "Synchronizing pages…" : "Discovering pages…" },
    });
    return promise;
  }

  const scheduler = new SyncScheduler({
    projectProvider: {
      async listProjects() {
        const settings = await repository.load();
        if (settings.connection.status !== "connected" || settings.mainFolder === null) return [];
        return settings.projects.map((project) => ({
          projectId: project.rootPageId,
          rootPageId: project.rootPageId,
          storageRoot: path.join(settings.mainFolder, project.relativeMirrorFolder),
        }));
      },
      getCommittedState: (project) => runtime.getCommittedState(project.projectId),
    },
    pauseStateProvider: {
      getGlobalAutomaticPaused: async () => (await repository.load()).globallyPaused,
      setGlobalAutomaticPaused: (paused) => repository.setGlobalPause(paused),
      async getProjectAutomaticPaused(projectId) {
        const project = await repository.getProject(projectId);
        return project === null ? true : project.paused;
      },
      setProjectAutomaticPaused: (projectId, paused) => repository.setProjectPause(projectId, paused),
    },
    syncRunner: {
      run: (input) => executeProject({ projectKey: input.projectId, mode: input.mode, signal: input.signal }),
    },
    removalExecutor: {
      applyRemovalCandidate: ({ candidate }) => runtime.applyRemovalCandidate(candidate.projectId, candidate),
    },
    ...options.schedulerOptions,
  });

  return {
    start: () => scheduler.start(),
    stop: () => scheduler.stop(),
    evaluate: () => scheduler.evaluate(),
    async whenIdle() {
      await scheduler.whenIdle();
      await Promise.allSettled([...activeRuns.values()].map((run) => run.promise));
    },
    runProject: ({ projectKey, mode }) => executeProject({ projectKey, mode }),
    retryProject(projectKey) {
      const active = activeRuns.get(projectKey);
      if (active) return active.promise;
      const latestResult = latestRuns.get(projectKey);
      if (!latestResult || !["incremental", "refresh_hierarchy", "full"].includes(latestResult.mode)) {
        const error = new Error("No previous sync is available to retry.");
        error.code = "NO_RETRY_AVAILABLE";
        return Promise.reject(error);
      }
      return executeProject({ projectKey, mode: latestResult.mode });
    },
    getProjectState(projectKey) {
      const active = activeRuns.get(projectKey);
      return {
        activity: active ? (active.cancelRequested ? "canceling" : "syncing") : "idle",
        activeMode: active?.mode ?? null,
        startedAt: active?.startedAt ?? null,
        progress: active ? { ...active.progress, ...(active.cancelRequested ? { stage: "Canceling…" } : {}) } : null,
        latestResult: latestRuns.get(projectKey) ?? null,
      };
    },
    cancelProject(projectKey) {
      const active = activeRuns.get(projectKey);
      if (!active) return false;
      active.cancelRequested = true;
      active.controller.abort();
      return true;
    },
    setGlobalAutomaticPaused: (paused) => scheduler.setGlobalAutomaticPaused(paused),
    setProjectAutomaticPaused: (projectKey, paused) => scheduler.setProjectAutomaticPaused(projectKey, paused),
  };
}

module.exports = { createDesktopSyncCoordinator };
