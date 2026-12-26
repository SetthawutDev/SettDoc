/*
 * Purpose: Owns the desktop writer queue, scheduling lifecycle, run history, and cross-project barriers.
 * Used by:
 *   - apps/desktop/main/src/main.cjs
 *   - tests/engine/sync-reconciliation-engine.discovery.test.cjs
 *   - tests/helpers/automatic-sync-qa.cjs
 *   - tests/integration/desktop-add-project.test.cjs
 *   - tests/integration/desktop-coordinator-shutdown.test.cjs
 *   - tests/integration/desktop-project-removal.test.cjs
 *   - tests/integration/desktop-runtime-storage-policy.test.cjs
 *   - tests/integration/desktop-shared-sync-queue.test.cjs
 *   - tests/integration/desktop-storage-change.test.cjs
 *   - tests/integration/desktop-sync-coordinator.test.cjs
 *   - tests/integration/desktop-sync-schedule.test.cjs
 *   - tests/integration/r05-sync-ui-integration.test.cjs
 *   - tests/integration/rel02-failure-classification.test.cjs
 *   - tests/integration/rel03-recovery.test.cjs
 *   - tests/integration/restart-recovery.test.cjs
 */
"use strict";

const path = require("node:path");
const { selectSyncMode } = require("../../../../packages/sync-core/src/sync-policy.cjs");
const { SyncScheduler } = require("../../../../packages/sync-core/src/sync-scheduler.cjs");
const { SettingsRepository } = require("../../../../packages/storage/src/settings-repository.cjs");
const { LatestRunRepository } = require("../../../../packages/storage/src/latest-run-repository.cjs");
const { issuesFromResult, issueFromError } = require("../../../../packages/shared-contracts/src/sync-issues.cjs");
const { createSyncRuntime } = require("./sync-runtime.cjs");
const { readSyncSchedule } = require("./sync-schedule.cjs");

// Cancellation is observed around asynchronous boundaries so a later result cannot silently
// continue work after the caller stopped waiting.
function createDesktopSyncCoordinator(options = {}) {
  if (typeof options.stateDirectory !== "string" || !options.stateDirectory) {
    throw new TypeError("stateDirectory is required.");
  }
  const repository = options.repository ?? new SettingsRepository({ stateDirectory: options.stateDirectory });
  const runtime = options.runtime ?? createSyncRuntime({ stateDirectory: options.stateDirectory, repository });
  const latestRunRepository = options.latestRunRepository ?? new LatestRunRepository({ stateDirectory: options.stateDirectory });
  let initialization;
  const activeRuns = new Map();
  const latestRuns = new Map();
  // Current maintenance observations never replace completed synchronization history.
  const maintenanceStates = new Map();
  function recordCleanupStatus(projectKey, status) {
    const pendingCount = status.pendingCount;
    const missingPageCount = status.missingPageCount ?? 0;
    if (pendingCount > 0 || missingPageCount > 0) {
      maintenanceStates.set(projectKey, { status: "pending", pendingCount, missingPageCount,
        issues: [{ kind: "cleanup", scope: "maintenance" }] });
    } else maintenanceStates.delete(projectKey);
  }
  function recordCleanupError(projectKey, error) {
    maintenanceStates.set(projectKey, { status: "unavailable", issues: [issueFromError(error, "maintenance")] });
  }
  let storageChanging = false;
  let shuttingDown = false;
  let running = false;
  let startPromise;
  let shutdownPromise;
  const coordinatedOperations = new Set();
  const shutdownError = () => Object.assign(new Error("DocNest is stopping."), { code: "APP_STOPPING" });
  function trackOperation(operation) {
    if (shuttingDown) return Promise.reject(shutdownError());
    const promise = operation();
    coordinatedOperations.add(promise);
    return promise.finally(() => coordinatedOperations.delete(promise));
  }
  const storageError = () => Object.assign(new Error("Storage is being changed."), { code: "STORAGE_BUSY" });
  const registrationOperations = new Set();
  const removalBarriers = new Set();
  const removedProjects = new Set();
  const removingError = () => Object.assign(new Error("The project is being removed."), { code: "PROJECT_REMOVING" });

  // Cancellation is observed around asynchronous boundaries so a later result cannot silently
  // continue work after the caller stopped waiting.
  function executeProject({ projectKey, mode, signal, routine = false }) {
    if (shuttingDown) return Promise.reject(shutdownError());
    if (storageChanging) return Promise.reject(storageError());
    if (removalBarriers.has(projectKey)) return Promise.reject(removingError());
    if (removedProjects.has(projectKey)) {
      return repository.getProject(projectKey).then((project) => {
        if (!project) throw Object.assign(new Error("The project is not registered."), { code: "PROJECT_NOT_FOUND" });
        removedProjects.delete(projectKey);
        return executeProject({ projectKey, mode, signal, routine });
      });
    }
    const active = activeRuns.get(projectKey);
    if (active) return active.promise;
    const controller = new AbortController();
    const startedAt = new Date().toISOString();
    const abort = () => controller.abort();
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort, { once: true });
    const promise = Promise.resolve().then(async () => {
      let finalResult, runError;
      try {
        try {
          if (removalBarriers.has(projectKey)) throw removingError();
          if (routine) {
            const state = await runtime.getCommittedState(projectKey);
            const clock = options.schedulerOptions?.clock;
            const value = clock ? (typeof clock === "function" ? clock() : clock.now()) : Date.now();
            const now = value instanceof Date ? value.getTime() : typeof value === "string" ? Date.parse(value) : value;
            mode = selectSyncMode(state, now, scheduler.intervals);
            activeRuns.get(projectKey).mode = mode;
          }
          // A barrier may have arrived while committed state was being read.
          if (controller.signal.aborted) throw Object.assign(new Error("Canceled."), { code: "canceled" });
          let result = await runtime.runProject({
            projectKey, mode, signal: controller.signal,
            onProgress(progress, effectiveMode) {
              const active = activeRuns.get(projectKey);
              if (active?.controller === controller) {
                active.progress = { ...progress };
                if (["incremental", "refresh_hierarchy", "full"].includes(effectiveMode)) active.mode = effectiveMode;
              }
            },
          });
          let outcome = controller.signal.aborted ? "canceled" : result.outcome;
          let cleanupComplete = true;
          if (typeof runtime.finishCleanup === "function" && !controller.signal.aborted) {
            try {
              const cleanup = outcome === "success"
                ? await runtime.finishCleanup(projectKey, controller.signal)
                : await runtime.getCleanupStatus(projectKey);
              recordCleanupStatus(projectKey, cleanup);
              if (cleanup.pendingCount > 0) {
                cleanupComplete = false;
                if (outcome === "success") outcome = "partial_success";
              }
            } catch (error) {
              recordCleanupError(projectKey, error);
              cleanupComplete = false;
              if (outcome === "success") outcome = "partial_success";
            }
          } else if ((result.mode ?? mode) === "full" && outcome === "success") {
            let pendingRemovals = 0;
            for (const candidate of result.removalCandidates ?? []) {
              if (controller.signal.aborted) { outcome = "canceled"; break; }
              try {
                const removal = await runtime.applyRemovalCandidate(projectKey, candidate);
                if (removal?.status !== "removed") { outcome = "partial_success"; pendingRemovals += 1; }
              } catch {
                outcome = "partial_success";
                pendingRemovals += 1;
              }
            }
            recordCleanupStatus(projectKey, { pendingCount: pendingRemovals });
          }
          // Complete a new page only after Full cleanup has archived the
          // confirmed-absent page that previously owned its destination.
          // Full must have validated every new candidate before removal began.
          const deferred = result.deferredPageIds ?? [];
          if (deferred.length > 0) {
            const resolved = new Map(result.pages.map((page) => [page.pageId, page]));
            if (outcome === "success" && cleanupComplete && !controller.signal.aborted
              && typeof runtime.finishCleanup === "function") {
              try {
                const followup = await runtime.runProject({
                  projectKey, mode: "incremental", signal: controller.signal,
                  onProgress(progress) {
                    const active = activeRuns.get(projectKey);
                    if (active?.controller === controller) active.progress = { ...progress };
                  },
                });
                for (const pageId of deferred) {
                  const page = followup.pages.find((item) => item.pageId === pageId);
                  resolved.set(pageId, page || { pageId, status: "pending", classification: "pending" });
                }
                result = {
                  ...result,
                  pages: [...resolved.values()],
                  failures: [...result.failures, ...followup.failures],
                  issues: [...issuesFromResult(result), ...issuesFromResult(followup)].slice(0, 5),
                  summary: {
                    ...result.summary,
                    committed: (result.summary?.committed ?? 0)
                      + deferred.filter((id) => resolved.get(id)?.status === "committed").length,
                    unchanged: (result.summary?.unchanged ?? 0)
                      + deferred.filter((id) => resolved.get(id)?.status === "unchanged").length,
                    failed: (result.summary?.failed ?? 0) + (followup.summary?.failed ?? 0),
                    inaccessible: (result.summary?.inaccessible ?? 0) + (followup.summary?.inaccessible ?? 0),
                  },
                };
                if (followup.outcome !== "success") {
                  outcome = followup.outcome === "canceled" ? "canceled" : "partial_success";
                }
              } catch (error) {
                result = { ...result, issues: [...issuesFromResult(result), issueFromError(error)].slice(0, 5) };
                outcome = controller.signal.aborted ? "canceled" : "partial_success";
              }
            } else {
              if (outcome === "success") outcome = "partial_success";
            }
            for (const pageId of deferred) {
              if (!resolved.has(pageId)) {
                resolved.set(pageId, { pageId, status: "pending", classification: "pending" });
              }
            }
            result = { ...result, pages: [...resolved.values()] };
            const missingPageCount = deferred.filter((id) => resolved.get(id)?.status === "pending").length;
            if (missingPageCount > 0) {
              const maintenance = maintenanceStates.get(projectKey);
              if (maintenance?.status !== "unavailable") {
                recordCleanupStatus(projectKey, { pendingCount: maintenance?.pendingCount ?? 0, missingPageCount });
              }
              if (outcome === "success") outcome = "partial_success";
            }
          }
          if (controller.signal.aborted) outcome = "canceled";
          if (outcome === "success" && maintenanceStates.has(projectKey)) outcome = "partial_success";
          const { deferredPageIds: _deferredPageIds, ...publicResult } = result;
          finalResult = { ...publicResult,
            ...(maintenanceStates.has(projectKey) ? { issues: [...maintenanceStates.get(projectKey).issues,
              ...issuesFromResult({ ...result, outcome })].slice(0, 5) } : {}),
            mode: result.mode ?? activeRuns.get(projectKey)?.mode ?? mode, outcome, removalCandidates: [], startedAt, completedAt: new Date().toISOString() };
        } catch (error) {
          runError = controller.signal.aborted ? undefined : error;
          finalResult = {
            mode: activeRuns.get(projectKey)?.mode ?? mode,
            outcome: controller.signal.aborted ? "canceled" : "failed",
            startedAt,
            completedAt: new Date().toISOString(),
            summary: { failed: 0 },
            issues: controller.signal.aborted ? [] : [issueFromError(error)],
            removalCandidates: [],
          };
        }
        if (await repository.getProject(projectKey)) {
          latestRuns.set(projectKey, finalResult);
          // A persistence failure must not rewrite an actually reached terminal outcome.
          await latestRunRepository.set(projectKey, finalResult);
        }
        if (runError) throw runError;
        return finalResult;
      } finally {
        signal?.removeEventListener("abort", abort);
        activeRuns.delete(projectKey);
      }
    });
    activeRuns.set(projectKey, {
      controller, promise, mode: routine ? null : mode, cancelRequested: false, startedAt,
      progress: { stage: routine ? "Determining synchronization mode…" : mode === "incremental" ? "Synchronizing pages…" : "Discovering pages…" },
    });
    return promise;
  }

  const scheduler = new SyncScheduler({
    projectProvider: {
      async listProjects({ manual = false } = {}) {
        const settings = await repository.load();
        if (storageChanging) return [];
        if (settings.mainFolder === null) {
          if (manual) throw Object.assign(new Error("Storage is unavailable."), { code: "STORAGE_UNAVAILABLE" });
          return [];
        }
        if (!manual && settings.connection.status !== "connected") return [];
        return settings.projects.filter((project) => !removalBarriers.has(project.rootPageId)).map((project) => ({
          projectId: project.rootPageId,
          rootPageId: project.rootPageId,
          storageRoot: path.join(settings.mainFolder, project.relativeMirrorFolder),
        }));
      },
      getCommittedState: (project) => (runtime.getSchedulingState ?? runtime.getCommittedState)(project.projectId),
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
      async run(input) {
        return executeProject({ projectKey: input.projectId, mode: input.mode, signal: input.signal, routine: input.routine });
      },
    },
    removalExecutor: {
      applyRemovalCandidate: ({ candidate }) => runtime.applyRemovalCandidate(candidate.projectId, candidate),
    },
    ...options.schedulerOptions,
    maxConcurrentProjects: 1,
  });

  function requestManual(projectKey, mode, routine = false) {
    if (shuttingDown) return Promise.reject(shutdownError());
    if (storageChanging) return Promise.reject(storageError());
    if (removalBarriers.has(projectKey)) return Promise.reject(removingError());
    return scheduler.requestManual(projectKey, mode, { waitForCompletion: true, routine }).then(({ engineResult, error }) => {
      if (error) throw error;
      return engineResult;
    });
  }

  const coordinator = {
    initialize() {
      if (!initialization) initialization = (async () => {
        const settings = await repository.load();
        const keys = new Set(settings.projects.map((project) => project.rootPageId));
        const persisted = await latestRunRepository.load();
        for (const run of persisted.runs) {
          if (keys.has(run.projectKey)) latestRuns.set(run.projectKey, run);
        }
        if (persisted.runs.some((run) => !keys.has(run.projectKey))) await latestRunRepository.retain(keys);
        if (!storageChanging) await runtime.recoverStartup?.();
        if (!storageChanging && typeof runtime.getCleanupStatus === "function") {
          for (const project of settings.projects) {
            try {
              const status = await runtime.getCleanupStatus(project.rootPageId);
              recordCleanupStatus(project.rootPageId, status);
            } catch (error) { recordCleanupError(project.rootPageId, error); }
          }
        }
      })();
      return initialization;
    },
    start() {
      if (shuttingDown) return Promise.reject(shutdownError());
      if (!startPromise) startPromise = coordinator.initialize().then(() => scheduler.start()).then(() => { running = !shuttingDown; });
      return startPromise;
    },
    stop() { running = false; scheduler.stop(); startPromise = undefined; },
    isRunning: () => running && !shuttingDown,
    isShuttingDown: () => shuttingDown,
    shutdown() {
      if (shutdownPromise) return shutdownPromise;
      shuttingDown = true;
      running = false;
      scheduler.stop();
      for (const active of activeRuns.values()) {
        active.cancelRequested = true;
        active.controller.abort();
      }
      const initialSchedulerBarrier = scheduler.quiescing ? null : scheduler.beginQuiescence();
      shutdownPromise = (async () => {
        // Startup may still be installing its timer; stop it again once settled.
        await startPromise?.catch(() => {});
        scheduler.stop();
        // Storage/removal already own barriers. Let those operations finish safely
        // before acquiring permanent application-wide quiescence.
        await Promise.allSettled([...coordinatedOperations]);
        const schedulerBarrier = initialSchedulerBarrier ?? (scheduler.quiescing ? null : scheduler.beginQuiescence());
        await Promise.allSettled([...registrationOperations]);
        const runtimeBarrier = storageChanging ? null : runtime.beginStorageChange();
        await Promise.allSettled([...activeRuns.values()].map((run) => run.promise));
        await schedulerBarrier?.wait();
        await scheduler.whenIdle();
        await runtimeBarrier?.wait();
        // These barriers intentionally remain held until process exit.
      })();
      return shutdownPromise;
    },
    getScheduleSnapshot: () => shuttingDown ? Promise.resolve(null) : trackOperation(() => readSyncSchedule(scheduler, activeRuns)),
    evaluate: () => shuttingDown ? Promise.reject(shutdownError()) : scheduler.evaluate(),
    async whenIdle() {
      await scheduler.whenIdle();
      await Promise.allSettled([...activeRuns.values()].map((run) => run.promise));
    },
    // All requests reserve the shared queue; explicit modes are never reselected.
    requestSync: (projectKey) => requestManual(projectKey, "incremental", true),
    runProject: ({ projectKey, mode }) => requestManual(projectKey, mode),
    retryProject(projectKey) {
      if (shuttingDown) return Promise.reject(shutdownError());
      if (storageChanging) return Promise.reject(storageError());
      if (removalBarriers.has(projectKey)) return Promise.reject(removingError());
      const latestResult = latestRuns.get(projectKey);
      if (!latestResult || !["incremental", "refresh_hierarchy", "full"].includes(latestResult.mode)) {
        const error = new Error("No previous sync is available to retry.");
        error.code = "NO_RETRY_AVAILABLE";
        return Promise.reject(error);
      }
      return requestManual(projectKey, latestResult.mode);
    },
    getProjectState(projectKey) {
      const active = activeRuns.get(projectKey);
      return {
        activity: active ? (active.cancelRequested ? "canceling" : "syncing") : scheduler.pending.some((job) => job.projectId === projectKey) ? "queued" : "idle",
        activeMode: active?.mode ?? null,
        startedAt: active?.startedAt ?? null,
        progress: active ? { ...active.progress, ...(active.cancelRequested ? { stage: "Canceling…" } : {}) } : null,
        latestResult: latestRuns.get(projectKey) ?? null,
        maintenance: maintenanceStates.has(projectKey) ? structuredClone(maintenanceStates.get(projectKey)) : null,
      };
    },
    cancelProject(projectKey) {
      const active = activeRuns.get(projectKey);
      if (active) active.cancelRequested = true;
      return scheduler.cancel(projectKey);
    },
    withProjectRegistration(operation, projectKey) {
      if (shuttingDown) return Promise.reject(shutdownError());
      if (storageChanging) return Promise.reject(storageError());
      const promise = Promise.resolve().then(async () => {
        // Clear a previously unregistered identity before publishing its new
        // configuration. Other simultaneous registrations/completions are untouched.
        if (projectKey && !await repository.getProject(projectKey)) {
          await latestRunRepository.remove(projectKey);
          latestRuns.delete(projectKey);
          maintenanceStates.delete(projectKey);
        }
        return operation();
      });
      registrationOperations.add(promise);
      return promise.finally(() => registrationOperations.delete(promise));
    },
    async withStorageChange(operation) {
      if (storageChanging || removalBarriers.size > 0) throw storageError();
      storageChanging = true;
      let barrier;
      let schedulerBarrier;
      let recoveryRequired = false;
      try {
        barrier = runtime.beginStorageChange();
        schedulerBarrier = scheduler.beginQuiescence();
        for (const [projectKey, active] of activeRuns) {
          scheduler.cancel(projectKey);
          active.cancelRequested = true;
          active.controller.abort();
        }
        await Promise.allSettled([...activeRuns.values()].map((run) => run.promise));
        await barrier.wait();
        await Promise.allSettled([...registrationOperations]);
        await schedulerBarrier.wait();
        return await operation();
      } catch (error) {
        recoveryRequired = error?.storageRecoveryRequired === true;
        throw error;
      } finally {
        // Do not let writers recreate old mirror paths if compensation was blocked.
        if (!recoveryRequired) {
          barrier?.release();
          storageChanging = false;
          schedulerBarrier?.release();
        }
      }
    },
    isStorageChanging: () => storageChanging,
    isProjectRemoving: (projectKey) => removalBarriers.has(projectKey),
    async withProjectRemoval(projectKey, operation) {
      if (storageChanging) throw storageError();
      if (removalBarriers.has(projectKey)) throw removingError();
      removalBarriers.add(projectKey);
      let previousPaused;
      let removed = false;
      let runtimeBarrier;
      try {
        runtimeBarrier = runtime.beginProjectRemoval(projectKey);
        const project = await repository.getProject(projectKey);
        if (!project) throw Object.assign(new Error("The project is not registered."), { code: "PROJECT_NOT_FOUND" });
        previousPaused = project.paused;
        await scheduler.setProjectAutomaticPaused(projectKey, true);
        scheduler.cancel(projectKey, { includePending: true });
        const active = activeRuns.get(projectKey);
        if (active) {
          active.cancelRequested = true;
          active.controller.abort();
          await active.promise.catch(() => {});
        }
        await runtimeBarrier?.wait();
        const result = await operation();
        removed = true;
        removedProjects.add(projectKey);
        latestRuns.delete(projectKey);
        maintenanceStates.delete(projectKey);
        await latestRunRepository.remove(projectKey);
        return result;
      } finally {
        try {
          if (!removed && previousPaused !== undefined && await repository.getProject(projectKey)) {
            await scheduler.setProjectAutomaticPaused(projectKey, previousPaused);
          }
        } finally {
          runtimeBarrier?.release();
          removalBarriers.delete(projectKey);
        }
      }
    },
    setGlobalAutomaticPaused: (paused) => scheduler.setGlobalAutomaticPaused(paused),
    setProjectAutomaticPaused: (projectKey, paused) => scheduler.setProjectAutomaticPaused(projectKey, paused),
  };
  for (const name of ["withStorageChange", "withProjectRemoval"]) {
    const operation = coordinator[name];
    coordinator[name] = (...args) => trackOperation(() => operation(...args));
  }
  return coordinator;
}

module.exports = { createDesktopSyncCoordinator };
