/*
 * Purpose: Checks desktop coordinator shutdown behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { memoryLatestRuns } = require("../helpers/memory-latest-runs.cjs");
const { createDesktopSyncCoordinator } = require("../../apps/desktop/main/src/sync-coordinator.cjs");
function deferred() { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; }
function harness(options = {}) {
  const settings = { connection: { status: "connected" }, mainFolder: "/mirror", globallyPaused: options.paused ?? false,
    projects: [{ rootPageId: "a", relativeMirrorFolder: "a", paused: false }] };
  const repository = { load: async () => settings, getProject: async () => settings.projects[0],
    setGlobalPause: async (paused) => { settings.globallyPaused = paused; },
    setProjectPause: async (_key, paused) => { settings.projects[0].paused = paused; } };
  const calls = [];
  const timer = { setInterval() { calls.push("timer-start"); return 1; }, clearInterval() { calls.push("timer-stop"); } };
  const runtime = {
    async getCommittedState() { await options.evaluationGate; return {}; },
    async runProject(input) { calls.push(input); options.onRun?.(input); return options.run?.(input) ?? { outcome: "success", removalCandidates: [] }; },
    async applyRemovalCandidate() { calls.push("removal"); return { status: "removed" }; },
    beginStorageChange() { calls.push("runtime-barrier"); return { wait: async () => { await options.runtimeDrain; calls.push("runtime-drained"); }, release: () => calls.push("runtime-release") }; },
    beginProjectRemoval() { return { wait: async () => {}, release: () => {} }; },
  };
  const coordinator = createDesktopSyncCoordinator({ latestRunRepository: memoryLatestRuns(), stateDirectory: "/state", repository, runtime, schedulerOptions: { timer } });
  return { coordinator, settings, calls };
}
test("shutdown blocks new work, cancels automatic and manual work, stops timer, drains runtime, preserves pauses", async () => {
  const writer = deferred(), started = deferred(), drain = deferred();
  let signal;
  const h = harness({ onRun: (input) => { signal = input.signal; started.resolve(); }, run: () => writer.promise, runtimeDrain: drain.promise });
  await h.coordinator.start(); await started.promise;
  const duplicate = h.coordinator.runProject({ projectKey: "a", mode: "incremental" });
  const shutdown = h.coordinator.shutdown();
  assert.equal(h.coordinator.shutdown(), shutdown);
  assert.equal(h.coordinator.isRunning(), false); assert.equal(signal.aborted, true);
  assert.equal(h.coordinator.getProjectState("a").activity, "canceling");
  assert.ok(h.calls.includes("timer-stop"));
  for (const operation of [
    () => h.coordinator.runProject({ projectKey: "a", mode: "full" }),
    () => h.coordinator.retryProject("a"), () => h.coordinator.start(), () => h.coordinator.evaluate(),
    () => h.coordinator.withProjectRegistration(() => assert.fail("new registration")),
    () => h.coordinator.withStorageChange(() => assert.fail("new storage operation")),
    () => h.coordinator.withProjectRemoval("a", () => assert.fail("new removal")),
  ]) await assert.rejects(operation(), { code: "APP_STOPPING" });
  let done = false; shutdown.then(() => { done = true; });
  writer.resolve({ outcome: "success", mode: "full", removalCandidates: [{ pageId: "obsolete" }] });
  assert.equal((await duplicate).outcome, "canceled");
  await h.coordinator.whenIdle();
  assert.equal(h.coordinator.getProjectState("a").latestResult.outcome, "canceled");
  assert.equal(h.calls.includes("removal"), false); assert.equal(done, false);
  drain.resolve(); await shutdown;
  assert.equal(done, true); assert.equal(h.settings.globallyPaused, false); assert.equal(h.settings.projects[0].paused, false);
  assert.equal(h.calls.includes("runtime-release"), false); assert.ok(h.calls.includes("runtime-drained"));
});
test("shutdown during scheduler startup clears the late timer and drains without starting work", async () => {
  const gate = deferred(); const h = harness({ evaluationGate: gate.promise });
  const starting = h.coordinator.start();
  await new Promise(setImmediate);
  const quitting = h.coordinator.shutdown(); gate.resolve();
  await Promise.all([starting, quitting]);
  assert.equal(h.calls.filter((call) => typeof call === "object").length, 0);
  assert.ok(h.calls.indexOf("timer-stop") > h.calls.indexOf("timer-start"));
  assert.equal(h.coordinator.isRunning(), false);
});
test("shutdown drains in-flight registration and conflict operations instead of terminating early", async () => {
  const registration = deferred(), conflict = deferred();
  const h = harness({ paused: true, runtimeDrain: conflict.promise }); await h.coordinator.start();
  const registering = h.coordinator.withProjectRegistration(() => registration.promise);
  const quitting = h.coordinator.shutdown(); let done = false; quitting.then(() => { done = true; });
  await new Promise(setImmediate); assert.equal(done, false); assert.equal(h.calls.includes("runtime-barrier"), false);
  registration.resolve(); await registering; await new Promise(setImmediate);
  assert.equal(h.calls.includes("runtime-barrier"), true); assert.equal(done, false);
  conflict.resolve(); await quitting; assert.equal(h.settings.globallyPaused, true);
});
for (const kind of ["storage", "removal"]) test(`shutdown waits for already admitted ${kind} operation before permanent quiescence`, async () => {
  const gate = deferred(), started = deferred(); const h = harness({ paused: true }); await h.coordinator.start();
  const work = async () => { started.resolve(); await gate.promise; };
  const operation = kind === "storage" ? h.coordinator.withStorageChange(work) : h.coordinator.withProjectRemoval("a", work);
  await started.promise;
  const quitting = h.coordinator.shutdown(); let done = false; quitting.then(() => { done = true; });
  await new Promise(setImmediate); assert.equal(done, false);
  gate.resolve(); await operation; await quitting;
  assert.equal(done, true); assert.equal(h.coordinator.isRunning(), false); assert.equal(h.settings.globallyPaused, true);
});
test("concurrent startup calls initialize scheduling once", async () => {
  const h = harness({ paused: true });
  await Promise.all([h.coordinator.start(), h.coordinator.start()]);
  assert.equal(h.calls.filter((call) => call === "timer-start").length, 1);
  await h.coordinator.shutdown();
});
