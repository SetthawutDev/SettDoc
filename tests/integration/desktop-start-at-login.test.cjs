/*
 * Purpose: Checks desktop start at login behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const { SettingsRepository } = require("../../packages/storage/src/settings-repository.cjs");
test("Settings Start at Login updates native login item and persisted preference in both directions", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-i27-login-"));
  try {
    const handlers = new Map(), native = [];
    const source = path.resolve(__dirname, "../../apps/desktop/main/src/settings-ipc.cjs");
    const localRequire = createRequire(source), module = { exports: {} };
    vm.runInNewContext(await fs.readFile(source, "utf8"), { module, require: (name) => name === "electron" ? {
      app: { getPath: () => directory, getVersion: () => "0.0.0", setLoginItemSettings: (settings) => native.push(settings) },
      ipcMain: { handle: (channel, callback) => handlers.set(channel, callback) }, clipboard: {},
    } : localRequire(name) });
    module.exports.registerSettingsIpc();
    const repository = new SettingsRepository({ stateDirectory: directory });
    for (const enabled of [true, false]) {
      const state = await handlers.get("docnest:settings:perform")(null, { type: "setStartAtLogin", enabled });
      assert.equal(native.at(-1).openAtLogin, enabled);
      assert.equal(state.startAtLogin, enabled); assert.equal((await repository.load()).startAtLogin, enabled);
    }
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});
test("preload lifecycle subscription strips Electron event and removes its exact listener", async () => {
  const source = path.resolve(__dirname, "../../apps/desktop/preload/src/preload.cjs");
  const events = new Map(), invokes = []; let api;
  vm.runInNewContext(await fs.readFile(source, "utf8"), { require: () => ({
    contextBridge: { exposeInMainWorld: (_name, exposed) => { api = exposed; } },
    ipcRenderer: {
      invoke: (...args) => { invokes.push(args); return Promise.resolve(null); },
      on: (channel, listener) => events.set(channel, listener),
      removeListener: (channel, listener) => { assert.equal(events.get(channel), listener); events.delete(channel); },
    },
  }) });
  const received = []; const unsubscribe = api.lifecycle.subscribe((...args) => received.push(args));
  const snapshot = { phase: "awaitingChoice" };
  events.get("docnest:lifecycle:changed")({ secretElectronEvent: true }, snapshot);
  assert.deepEqual(received, [[snapshot]]); unsubscribe(); assert.equal(events.size, 0);
  await api.lifecycle.getSnapshot(); await api.lifecycle.perform({ type: "cancel" });
  assert.deepEqual(invokes, [["docnest:lifecycle:get"], ["docnest:lifecycle:perform", { type: "cancel" }]]);
});
