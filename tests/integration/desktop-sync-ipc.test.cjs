/*
 * Purpose: Checks desktop sync ipc behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const path = require("node:path");

test("sync IPC forwards real active metadata and maps canceled completed runs safely", async () => {
  const source = path.resolve(__dirname, "../../apps/desktop/main/src/sync-ipc.cjs");
  const localRequire = createRequire(source);
  const handlers = new Map();
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(source, "utf8"), {
    module,
    require: (name) => name === "electron"
      ? { ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) } }
      : localRequire(name),
  });
  const state = {
    activity: "syncing", activeMode: "full", startedAt: "2026-10-01T00:00:00Z",
    progress: { completed: 17, total: 42, stage: "Synchronizing pages…" }, latestResult: null,
  };
  module.exports.registerSyncIpc({ syncCoordinator: { getProjectState: () => state } });
  const active = handlers.get("docnest:sync:get")(null, "root-a");
  assert.equal(active.startedAt, state.startedAt);
  assert.equal(active.activeMode, "full");
  assert.deepEqual(active.progress, state.progress);
  state.activity = "idle";
  state.activeMode = null;
  state.startedAt = null;
  state.progress = null;
  state.latestResult = {
    mode: "full", outcome: "canceled", startedAt: "2026-10-01T00:00:00Z",
    completedAt: "2026-10-01T00:00:31Z", summary: { committed: 17 },
  };
  const final = handlers.get("docnest:sync:get")(null, "root-a");
  assert.equal(final.progress, null);
  assert.equal(final.latestRun.outcome, "canceled");
  assert.equal(final.latestRun.retryAvailable, true);
  assert.equal(final.latestRun.mode, "full");
  assert.equal(final.latestRun.completedAt, state.latestResult.completedAt);
  assert.equal(final.latestRun.counts.successful, 17);
});
