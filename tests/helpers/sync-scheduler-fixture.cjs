/*
 * Purpose: Provides per-worker setup, live hook-owned resources, and shared fixture utilities for the related split behavior suites.
 * Used by:
 *   - tests/engine/sync-scheduler.discovery.test.cjs
 *   - tests/engine/sync-scheduler.publication.test.cjs
 *   - tests/engine/sync-scheduler.recovery.test.cjs
 *   - tests/engine/sync-scheduler.scheduling.test.cjs
 *   - tests/engine/sync-scheduler.test.cjs
 */
const test = require("node:test");

const assert = require("node:assert/strict");

const fs = require("node:fs/promises");

const path = require("node:path");


const { SYNC_MODES } = require("../../packages/sync-core/src/sync-engine.cjs");

const {
  JOB_SOURCES,
  SCHEDULER_INTERVALS,
  SyncScheduler,
} = require("../../packages/sync-core/src/sync-scheduler.cjs");


const START = Date.parse("2026-09-25T00:00:00.000Z");


function project(projectId) {
  return { projectId, rootPageId: `root-${projectId}`, storageRoot: `/mirror/${projectId}` };
}


function stateAt(value) {
  const completedAt = new Date(value).toISOString();
  return {
    lastSuccessfulSyncAt: completedAt,
    lastHierarchyDiscovery: { completedAt, complete: true },
    lastFullReconciliationAt: completedAt,
  };
}


function successful(mode, removalCandidates = []) {
  return { mode, outcome: "success", removalCandidates };
}


function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}


function fakeClock(value = START) {
  return {
    value,
    now() { return this.value; },
    advance(duration) { this.value += duration; },
  };
}


function fakeTimer() {
  return {
    operation: null,
    delay: null,
    cleared: false,
    setInterval(operation, delay) {
      this.operation = operation;
      this.delay = delay;
      return 1;
    },
    clearInterval(handle) {
      assert.equal(handle, 1);
      this.cleared = true;
    },
    fire() {
      return this.operation();
    },
  };
}


function fakePauseState(options = {}) {
  return {
    globalPaused: options.globalPaused === true,
    projectPaused: new Map(options.projectPaused || []),
    writes: [],
    async getGlobalAutomaticPaused() {
      return this.globalPaused;
    },
    async getProjectAutomaticPaused(projectId) {
      return this.projectPaused.get(projectId) === true;
    },
    async setGlobalAutomaticPaused(paused) {
      this.writes.push({ scope: "global", paused });
      this.globalPaused = paused;
    },
    async setProjectAutomaticPaused(projectId, paused) {
      this.writes.push({ scope: "project", projectId, paused });
      this.projectPaused.set(projectId, paused);
    },
  };
}


function harness(options = {}) {
  const clock = options.clock || fakeClock();
  const projects = options.projects || [project("a")];
  const states = options.states || new Map(projects.map((item) => [item.projectId, stateAt(clock.now())]));
  const calls = [];
  const removalCalls = [];
  const provider = options.projectProvider || {
    async listProjects() { return projects; },
    async getCommittedState(item) {
      const value = states.get(item.projectId);
      if (value instanceof Error) throw value;
      return value;
    },
  };
  const runner = options.runner || {
    async run(input) {
      calls.push(input);
      return successful(input.mode);
    },
  };
  const removalExecutor = options.removalExecutor || {
    async applyRemovalCandidate(input) {
      removalCalls.push(input);
      return { status: "removed", pageId: input.candidate.pageId };
    },
  };
  const pauseStateProvider = options.pauseStateProvider || fakePauseState();
  const scheduler = new SyncScheduler({
    syncRunner: runner,
    projectProvider: provider,
    pauseStateProvider,
    removalExecutor,
    clock,
    timer: options.timer || fakeTimer(),
    maxConcurrentProjects: options.maxConcurrentProjects,
    manualBurstLimit: options.manualBurstLimit,
  });
  return {
    scheduler,
    clock,
    projects,
    states,
    calls,
    removalCalls,
    runner,
    provider,
    pauseStateProvider,
  };
}


async function settle(scheduler) {
  await scheduler.whenIdle();
  await Promise.resolve();
}
// Getters retain live hook-owned resources; each test worker has its own fixture module.
Object.defineProperties(module.exports, {
  test: { enumerable: true, get: () => test },
  assert: { enumerable: true, get: () => assert },
  fs: { enumerable: true, get: () => fs },
  path: { enumerable: true, get: () => path },
  SYNC_MODES: { enumerable: true, get: () => SYNC_MODES },
  JOB_SOURCES: { enumerable: true, get: () => JOB_SOURCES },
  SCHEDULER_INTERVALS: { enumerable: true, get: () => SCHEDULER_INTERVALS },
  SyncScheduler: { enumerable: true, get: () => SyncScheduler },
  START: { enumerable: true, get: () => START },
  project: { enumerable: true, get: () => project },
  stateAt: { enumerable: true, get: () => stateAt },
  successful: { enumerable: true, get: () => successful },
  deferred: { enumerable: true, get: () => deferred },
  fakeClock: { enumerable: true, get: () => fakeClock },
  fakeTimer: { enumerable: true, get: () => fakeTimer },
  fakePauseState: { enumerable: true, get: () => fakePauseState },
  harness: { enumerable: true, get: () => harness },
  settle: { enumerable: true, get: () => settle },
});
