/*
 * Purpose: Selects eligible work from committed coverage, pause choices, queue ownership, and retry restrictions.
 * Used by:
 *   - apps/desktop/main/src/sync-coordinator.cjs
 *   - packages/sync-core/src/sync-policy.cjs
 *   - tests/engine/scheduling-metadata.test.cjs
 *   - tests/engine/settings-project-registry.test.cjs
 *   - tests/engine/sync-policy.test.cjs
 *   - tests/engine/sync-reconciliation-engine.discovery.test.cjs
 *   - tests/engine/sync-scheduler.scheduling.test.cjs
 *   - tests/helpers/automatic-sync-qa.cjs
 *   - tests/helpers/sync-scheduler-fixture.cjs
 *   - tests/integration/desktop-shared-sync-queue.test.cjs
 *   - tests/integration/desktop-sync-coordinator.test.cjs
 *   - tests/integration/desktop-sync-schedule.test.cjs
 *   - tests/integration/r05-sync-ui-integration.test.cjs
 */
const { automaticSchedule, nextAutomaticSchedule } = require("./sync-scheduling-policy.cjs");
const { SYNC_MODES } = require("./sync-engine.cjs");

const JOB_SOURCES = Object.freeze({
  AUTOMATIC: "automatic",
  MANUAL: "manual",
  INTERNAL: "internal",
});

const SCHEDULER_INTERVALS = Object.freeze({
  incrementalMs: 5 * 60 * 1000,
  hierarchyMs: 15 * 60 * 1000,
  fullMs: 24 * 60 * 60 * 1000,
  evaluationMs: 60 * 1000,
  failureRetryMs: 5 * 60 * 1000,
});

const MODE_VALUES = new Set(Object.values(SYNC_MODES));
const COMPLETED_OUTCOMES = new Set(["success", "partial_success", "failed", "canceled"]);

function requireIdentity(value, name) {
  if (typeof value !== "string" || !value || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new TypeError(`${name} must be a stable non-empty identity.`);
  }
  return value;
}

function positiveInteger(value, name) {
  if (!Number.isInteger(value) || value < 1) throw new TypeError(`${name} must be a positive integer.`);
  return value;
}

function positiveDuration(value, name) {
  if (!Number.isFinite(value) || value <= 0) throw new TypeError(`${name} must be positive.`);
  return value;
}

function clockValue(clock) {
  const value = typeof clock === "function" ? clock() : clock.now();
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  throw new TypeError("The scheduler clock must return a Date, timestamp, or ISO date string.");
}

function completedAt(timestamp) {
  return new Date(timestamp).toISOString();
}

function frozenJob(job) {
  return Object.freeze({
    id: job.id,
    projectId: job.projectId,
    mode: job.mode,
    source: job.source,
    priority: job.priority,
    enqueuedAt: job.enqueuedAt,
  });
}

function safeRemovalResult(candidate, result) {
  return Object.freeze({
    pageId: candidate.pageId,
    status: typeof result?.status === "string" ? result.status : "failed",
    ...(typeof result?.reason === "string" ? { reason: result.reason } : {}),
  });
}

function failedRemovalResult(candidate, error) {
  return Object.freeze({
    pageId: candidate.pageId,
    status: "failed",
    category: typeof error?.code === "string" ? error.code : "operation_failed",
  });
}

class SyncScheduler {
  constructor(options = {}) {
    if (typeof options.syncRunner?.run !== "function") {
      throw new TypeError("A SyncEngine runner is required.");
    }
    if (typeof options.projectProvider?.listProjects !== "function"
      || typeof options.projectProvider?.getCommittedState !== "function") {
      throw new TypeError("A project configuration and committed-state provider is required.");
    }
    if (typeof options.pauseStateProvider?.getGlobalAutomaticPaused !== "function"
      || typeof options.pauseStateProvider?.getProjectAutomaticPaused !== "function"
      || typeof options.pauseStateProvider?.setGlobalAutomaticPaused !== "function"
      || typeof options.pauseStateProvider?.setProjectAutomaticPaused !== "function") {
      throw new TypeError("An authoritative pause-state provider is required.");
    }
    if (typeof options.removalExecutor?.applyRemovalCandidate !== "function") {
      throw new TypeError("A Safe Managed Removal executor is required.");
    }
    const clock = options.clock || { now: () => Date.now() };
    if (typeof clock !== "function" && typeof clock?.now !== "function") {
      throw new TypeError("An injected clock must be a function or expose now().");
    }
    const timer = options.timer || {
      setInterval: (operation, delay) => setInterval(operation, delay),
      clearInterval: (handle) => clearInterval(handle),
    };
    if (typeof timer.setInterval !== "function" || typeof timer.clearInterval !== "function") {
      throw new TypeError("An injected timer must expose setInterval() and clearInterval().");
    }

    this.syncRunner = options.syncRunner;
    this.projectProvider = options.projectProvider;
    this.pauseStateProvider = options.pauseStateProvider;
    this.removalExecutor = options.removalExecutor;
    this.clock = clock;
    this.timer = timer;
    this.intervals = Object.freeze({
      incrementalMs: positiveDuration(
        options.intervals?.incrementalMs ?? SCHEDULER_INTERVALS.incrementalMs,
        "incremental interval",
      ),
      hierarchyMs: positiveDuration(
        options.intervals?.hierarchyMs ?? SCHEDULER_INTERVALS.hierarchyMs,
        "hierarchy interval",
      ),
      fullMs: positiveDuration(
        options.intervals?.fullMs ?? SCHEDULER_INTERVALS.fullMs,
        "Full interval",
      ),
      evaluationMs: positiveDuration(
        options.intervals?.evaluationMs ?? SCHEDULER_INTERVALS.evaluationMs,
        "evaluation interval",
      ),
      failureRetryMs: positiveDuration(
        options.intervals?.failureRetryMs ?? SCHEDULER_INTERVALS.failureRetryMs,
        "failure retry interval",
      ),
    });
    this.maxConcurrentProjects = positiveInteger(
      options.maxConcurrentProjects ?? 1,
      "maxConcurrentProjects",
    );
    this.manualBurstLimit = positiveInteger(options.manualBurstLimit ?? 3, "manualBurstLimit");

    this.quiescing = false;
    this.globalAutomaticPaused = false;
    this.projectAutomaticPaused = new Map();
    this.projects = new Map();
    this.pending = [];
    this.manualAdmissions = new Set();
    this.active = new Map();
    this.latestRuns = new Map();
    this.automaticNotBefore = new Map();
    this.evaluationFailures = new Map();
    this.idleWaiters = [];
    this.nextJobId = 1;
    this.manualStartsSinceAutomatic = 0;
    this.timerHandle = null;
    this.evaluationInFlight = null;
  }

  async start() {
    if (this.timerHandle !== null) return;
    await this.evaluate();
    this.timerHandle = this.timer.setInterval(
      () => this.evaluate().catch(() => {}),
      this.intervals.evaluationMs,
    );
  }

  stop() {
    if (this.timerHandle === null) return;
    this.timer.clearInterval(this.timerHandle);
    this.timerHandle = null;
  }

  async evaluate() {
    if (this.evaluationInFlight) return this.evaluationInFlight;
    this.evaluationInFlight = this.evaluateOnce();
    try {
      return await this.evaluationInFlight;
    } finally {
      this.evaluationInFlight = null;
    }
  }

  async evaluateOnce() {
    const now = clockValue(this.clock);
    const projects = await this.projectProvider.listProjects();
    if (!Array.isArray(projects)) throw new TypeError("listProjects() must return an array.");
    this.globalAutomaticPaused = await this.readGlobalAutomaticPaused();
    for (const project of projects) {
      let projectId;
      try {
        projectId = this.rememberProject(project);
        this.projectAutomaticPaused.set(
          projectId,
          await this.readProjectAutomaticPaused(projectId),
        );
        if (this.automaticPaused(projectId)) continue;
        const state = await this.projectProvider.getCommittedState(project);
        this.evaluationFailures.delete(projectId);
        this.enqueueDueWork(project, state || {}, now);
      } catch (error) {
        if (projectId) {
          this.evaluationFailures.set(projectId, Object.freeze({
            category: typeof error?.code === "string" ? error.code : "state_unavailable",
            at: completedAt(now),
          }));
        }
      }
    }
    this.dispatch();
    return this.pending.map(frozenJob);
  }

  rememberProject(project) {
    if (!project || typeof project !== "object" || Array.isArray(project)) {
      throw new TypeError("A configured project must be an object.");
    }
    const projectId = requireIdentity(project.projectId, "projectId");
    requireIdentity(project.rootPageId, "rootPageId");
    if (typeof project.storageRoot !== "string" || !project.storageRoot) {
      throw new TypeError("storageRoot is required for a configured project.");
    }
    this.projects.set(projectId, Object.freeze({
      projectId,
      rootPageId: project.rootPageId,
      storageRoot: project.storageRoot,
    }));
    return projectId;
  }

  automaticSchedule(projectId, state, now) {
    return automaticSchedule(state, this.intervals, this.automaticNotBefore.get(projectId) || {}, now);
  }

  nextAutomaticSchedule(rows, now) {
    return nextAutomaticSchedule(rows, now);
  }

  enqueueDueWork(project, state, now) {
    const projectId = project.projectId;
    if (this.hasCoveringFull(projectId)) return;
    for (const row of this.automaticSchedule(projectId, state, now)) {
      if (row.status !== "due" || this.hasEquivalentJob(projectId, row.mode)) continue;
      this.enqueue(project, row.mode, row.mode === SYNC_MODES.REFRESH_HIERARCHY
        ? JOB_SOURCES.INTERNAL : JOB_SOURCES.AUTOMATIC, now);
    }
  }

  async requestManual(projectId, mode, { waitForCompletion = false, routine = false } = {}) {
    requireIdentity(projectId, "projectId");
    if (!MODE_VALUES.has(mode)) {
      throw new TypeError("mode must be incremental, refresh_hierarchy, or full.");
    }
    const admission = { projectId, canceled: this.quiescing };
    this.manualAdmissions.add(admission);
    try {
      const projects = await this.projectProvider.listProjects({ manual: true });
      if (admission.canceled || this.quiescing) return waitForCompletion
        ? { engineResult: { mode, outcome: "canceled" } } : null;
      if (!Array.isArray(projects)) throw new TypeError("listProjects() must return an array.");
      let project = null;
      for (const candidate of projects) {
        const candidateId = this.rememberProject(candidate);
        if (candidateId === projectId) project = this.projects.get(candidateId);
      }
      if (!project) throw Object.assign(new TypeError("The requested project is not configured."), { code: "PROJECT_NOT_FOUND" });

      const job = this.enqueue(project, mode, JOB_SOURCES.MANUAL, clockValue(this.clock));
      job.routine = routine;
      const completion = waitForCompletion ? new Promise((resolve) => { job.complete = resolve; }) : null;
      this.dispatch();
      return completion ?? frozenJob(job);
    } finally {
      this.manualAdmissions.delete(admission);
      this.resolveIdle();
    }
  }

  async setGlobalAutomaticPaused(paused) {
    if (typeof paused !== "boolean") throw new TypeError("paused must be boolean.");
    await this.pauseStateProvider.setGlobalAutomaticPaused(paused);
    this.globalAutomaticPaused = paused;
    if (paused) this.pending = this.pending.filter((job) => job.source === JOB_SOURCES.MANUAL);
    this.dispatch();
  }

  async setProjectAutomaticPaused(projectId, paused) {
    requireIdentity(projectId, "projectId");
    if (typeof paused !== "boolean") throw new TypeError("paused must be boolean.");
    await this.pauseStateProvider.setProjectAutomaticPaused(projectId, paused);
    if (paused) {
      this.projectAutomaticPaused.set(projectId, true);
      this.pending = this.pending.filter((job) => job.projectId !== projectId
        || job.source === JOB_SOURCES.MANUAL);
    } else {
      this.projectAutomaticPaused.set(projectId, false);
    }
    this.dispatch();
  }

  automaticPaused(projectId) {
    return this.quiescing || this.globalAutomaticPaused || this.projectAutomaticPaused.get(projectId) === true;
  }

  async readGlobalAutomaticPaused() {
    const paused = await this.pauseStateProvider.getGlobalAutomaticPaused();
    if (typeof paused !== "boolean") {
      throw new TypeError("Global automatic pause state must be boolean.");
    }
    return paused;
  }

  async readProjectAutomaticPaused(projectId) {
    const paused = await this.pauseStateProvider.getProjectAutomaticPaused(projectId);
    if (typeof paused !== "boolean") {
      throw new TypeError("Project automatic pause state must be boolean.");
    }
    return paused;
  }

  discardPending(matches) {
    this.pending = this.pending.filter((job) => {
      if (!matches(job)) return true;
      job.complete?.({ engineResult: { mode: job.mode, outcome: "canceled" } });
      return false;
    });
    this.resolveIdle();
  }

  cancel(projectId, { includePending = false } = {}) {
    requireIdentity(projectId, "projectId");
    let waiting = includePending && this.pending.some((job) => job.projectId === projectId);
    for (const admission of this.manualAdmissions) {
      if (admission.projectId === projectId) { admission.canceled = true; waiting = true; }
    }
    if (includePending) this.discardPending((job) => job.projectId === projectId);
    const active = this.active.get(projectId);
    if (!active) return waiting;
    active.cancelRequested = true;
    active.controller.abort();
    return true;
  }

  getProjectState(projectId) {
    requireIdentity(projectId, "projectId");
    const active = this.active.get(projectId);
    const queued = this.pending.filter((job) => job.projectId === projectId);
    const paused = this.automaticPaused(projectId);
    return Object.freeze({
      projectId,
      current: active ? "running" : queued.length > 0 ? "queued" : paused ? "paused" : "idle",
      automaticPaused: paused,
      activeJob: active ? Object.freeze({ ...frozenJob(active), cancelRequested: active.cancelRequested }) : null,
      queuedJobs: Object.freeze(queued.map(frozenJob)),
      latestRun: this.latestRuns.get(projectId) || null,
      evaluationFailure: this.evaluationFailures.get(projectId) || null,
    });
  }

  getState() {
    return Object.freeze({
      globalAutomaticPaused: this.globalAutomaticPaused,
      activeProjects: Object.freeze([...this.active.keys()].sort()),
      pendingJobs: Object.freeze(this.pending.map(frozenJob)),
    });
  }

  whenIdle() {
    if (this.manualAdmissions.size === 0 && this.active.size === 0 && this.pending.length === 0) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  enqueue(project, mode, source, now) {
    const job = {
      id: `sync-job-${this.nextJobId}`,
      projectId: project.projectId,
      project: this.projects.get(project.projectId) || project,
      mode,
      source,
      priority: source === JOB_SOURCES.MANUAL ? 0 : 1,
      enqueuedAt: completedAt(now),
    };
    this.nextJobId += 1;
    this.pending.push(job);
    return job;
  }

  hasEquivalentJob(projectId, mode) {
    return (this.active.get(projectId)?.source !== JOB_SOURCES.MANUAL && this.active.get(projectId)?.mode === mode)
      || this.pending.some((job) => job.projectId === projectId && job.mode === mode && job.source !== JOB_SOURCES.MANUAL);
  }

  hasCoveringFull(projectId) {
    return (this.active.get(projectId)?.source !== JOB_SOURCES.MANUAL && this.active.get(projectId)?.mode === SYNC_MODES.FULL)
      || this.pending.some((job) => job.projectId === projectId && job.mode === SYNC_MODES.FULL && job.source !== JOB_SOURCES.MANUAL);
  }

  nextRunnableJob() {
    const runnable = this.pending.filter((job) => !this.active.has(job.projectId));
    if (runnable.length === 0) return null;
    return this.selectNextJob(runnable);
  }

  selectNextJob(runnable) {
    if (runnable.length === 0) return null;
    const automatic = runnable.filter((job) => job.source !== JOB_SOURCES.MANUAL);
    const manual = runnable.filter((job) => job.source === JOB_SOURCES.MANUAL);
    const candidates = manual.length > 0
      && (automatic.length === 0 || this.manualStartsSinceAutomatic < this.manualBurstLimit)
      ? manual
      : automatic.length > 0 ? automatic : manual;
    return candidates.reduce((oldest, job) => job.id.localeCompare(oldest.id, undefined, { numeric: true }) < 0
      ? job : oldest);
  }

  beginQuiescence() {
    if (this.quiescing) throw new Error("Scheduler is already quiescing.");
    this.quiescing = true;
    for (const admission of this.manualAdmissions) admission.canceled = true;
    this.discardPending(() => true);
    for (const job of this.active.values()) {
      job.cancelRequested = true;
      job.controller.abort();
    }
    return {
      wait: async () => {
        await this.evaluationInFlight?.catch(() => {});
        this.discardPending(() => true);
        this.resolveIdle();
        await this.whenIdle();
      },
      release: () => { this.quiescing = false; },
    };
  }

  dispatch() {
    if (this.quiescing) { this.resolveIdle(); return; }
    while (this.active.size < this.maxConcurrentProjects) {
      const job = this.nextRunnableJob();
      if (!job) break;
      this.pending.splice(this.pending.indexOf(job), 1);
      const controller = new AbortController();
      job.controller = controller;
      job.cancelRequested = false;
      this.active.set(job.projectId, job);
      if (job.source === JOB_SOURCES.MANUAL) this.manualStartsSinceAutomatic += 1;
      else this.manualStartsSinceAutomatic = 0;
      if (job.source !== JOB_SOURCES.MANUAL) {
        const notBefore = this.automaticNotBefore.get(job.projectId) || {};
        const interval = this.intervals[job.mode === SYNC_MODES.FULL
          ? "fullMs" : job.mode === SYNC_MODES.REFRESH_HIERARCHY ? "hierarchyMs" : "incrementalMs"];
        notBefore[job.mode] = clockValue(this.clock) + interval;
        this.automaticNotBefore.set(job.projectId, notBefore);
      }
      void this.runJob(job);
    }
    this.resolveIdle();
  }

  async runJob(job) {
    let engineResult;
    let outcome;
    let schedulerFailure = null;
    let runError;
    const removalResults = [];
    try {
      engineResult = await this.syncRunner.run({
        projectId: job.project.projectId,
        rootPageId: job.project.rootPageId,
        storageRoot: job.project.storageRoot,
        mode: job.mode,
        signal: job.controller.signal,
        routine: job.routine === true,
      });
      outcome = COMPLETED_OUTCOMES.has(engineResult?.outcome) ? engineResult.outcome : "failed";
      if (!COMPLETED_OUTCOMES.has(engineResult?.outcome)) {
        schedulerFailure = Object.freeze({ stage: "sync_engine", category: "invalid_result" });
      }
      if (job.mode === SYNC_MODES.FULL && engineResult?.outcome === "success") {
        for (const candidate of engineResult.removalCandidates || []) {
          try {
            const result = await this.removalExecutor.applyRemovalCandidate({
              storageRoot: job.project.storageRoot,
              candidate,
            });
            removalResults.push(safeRemovalResult(candidate, result));
            if (result?.status !== "removed") outcome = "partial_success";
          } catch (error) {
            removalResults.push(failedRemovalResult(candidate, error));
            outcome = "partial_success";
          }
        }
      }
    } catch (error) {
      runError = job.controller.signal.aborted ? null : error;
      outcome = job.controller.signal.aborted ? "canceled" : "failed";
      schedulerFailure = Object.freeze({
        stage: "sync_engine",
        category: typeof error?.code === "string" ? error.code : "operation_failed",
      });
    }

    const result = Object.freeze({
      job: frozenJob(job),
      outcome,
      completedAt: completedAt(clockValue(this.clock)),
      engineResult: engineResult || null,
      removalResults: Object.freeze(removalResults),
      schedulerFailure,
    });
    this.latestRuns.set(job.projectId, result);
    this.active.delete(job.projectId);

    if (job.source !== JOB_SOURCES.MANUAL && outcome !== "success") {
      const notBefore = this.automaticNotBefore.get(job.projectId) || {};
      notBefore[job.mode] = clockValue(this.clock) + this.intervals.failureRetryMs;
      this.automaticNotBefore.set(job.projectId, notBefore);
    }
    job.complete?.({ engineResult: engineResult ?? { mode: job.mode, outcome }, error: runError });
    this.dispatch();
  }

  resolveIdle() {
    if (this.manualAdmissions.size !== 0 || this.active.size !== 0 || this.pending.length !== 0) return;
    const waiters = this.idleWaiters.splice(0);
    for (const resolve of waiters) resolve();
  }
}

module.exports = {
  JOB_SOURCES,
  SCHEDULER_INTERVALS,
  SyncScheduler,
};
