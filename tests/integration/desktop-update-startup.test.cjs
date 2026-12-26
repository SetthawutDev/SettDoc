/*
 * Purpose: Checks desktop update startup behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const vm = require("node:vm");

test("application startup wires the installed version, starts checking without awaiting network, and stops timers on quit", async () => {
  let started, checkerOptions, registeredChecker;
  const quitCallbacks = new Map(), opened = [];
  const checker = { starts: 0, stops: 0, start() { this.starts++; }, stop() { this.stops++; } };
  const app = { getPath: () => "/synthetic-profile-unused", getVersion: () => "7.8.9+installed", once: (event, fn) => quitCallbacks.set(event, fn) };
  const electron = { app, dialog: {}, shell: { openExternal: async url => opened.push(url) } };
  const repository = class {};
  const dependencies = {
    electron,
    "./launch-profile.cjs": { configureLaunchProfile: () => ({ qa: false }) },
    "./sync-runtime.cjs": { createSyncRuntime: () => ({}) },
    "./sync-coordinator.cjs": { createDesktopSyncCoordinator: () => ({ initialize: async () => {} }) },
    "./storage-change.cjs": { createStorageChangeService: () => ({ recoverStartup: async () => {} }) },
    "./settings-ipc.cjs": { registerSettingsIpc: options => { registeredChecker = options.updateChecker; } },
    "./storage-change-ipc.cjs": { registerStorageChangeIpc() {} },
    "./add-project-ipc.cjs": { registerAddProjectIpc() {} },
    "./dashboard-ipc.cjs": { registerDashboardIpc() {} },
    "./project-details-ipc.cjs": { registerProjectDetailsIpc() {} },
    "./sync-ipc.cjs": { registerSyncIpc() {} },
    "./update-checker.cjs": { createUpdateChecker: options => { checkerOptions = options; return checker; } },
    "../../../../packages/storage/src/settings-repository.cjs": { SettingsRepository: repository },
    "./app-lifecycle.cjs": { installApplicationLifecycle: options => ({ start() { started = options.initializeServices(); return started; } }) },
  };
  vm.runInNewContext(await fs.readFile(path.resolve(__dirname, "../../apps/desktop/main/src/main.cjs"), "utf8"), {
    process: { resourcesPath: "/synthetic-resources-unused" }, require: name => { assert.ok(Object.hasOwn(dependencies, name), `Unexpected startup dependency ${name}`); return dependencies[name]; },
  });
  await started;
  assert.equal(checkerOptions.currentVersion, "7.8.9+installed");
  assert.equal(registeredChecker, checker); assert.equal(checker.starts, 1); assert.equal(opened.length, 0);
  await checkerOptions.openExternal("https://github.com/SetthawutDev/SettDoc-Releases/releases/tag/v8.0.0");
  assert.equal(opened.length, 1);
  quitCallbacks.get("will-quit")(); assert.equal(checker.stops, 1);
});
