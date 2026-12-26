/*
 * Purpose: Checks desktop legacy settings startup behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const { seedSettingsFixture, fileInventory } = require("../helpers/legacy-settings-fixture.cjs");

for (const shape of ["fresh", "canonical-v1", "legacy-v1", "malformed"]) {
  test(`main startup with ${shape} settings preserves state and never touches credentials or Notion`, async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-legacy-startup-"));
    let services;
    t.after(async () => { services?.coordinator.stop(); await fs.rm(root, { recursive: true, force: true }); });
    const f = shape === "fresh" ? { stateDirectory: path.join(root, "absent") }
      : await seedSettingsFixture(root, shape !== "canonical-v1");
    if (shape === "malformed") await fs.writeFile(f.settingsPath, "{ synthetic broken settings");
    const before = await fileInventory(root);
    const credentialCalls = [];
    const credentialStore = Object.fromEntries(["readToken", "storeToken", "deleteToken"].map(name => [name, () => {
      credentialCalls.push(name); assert.fail(`startup must not ${name}`);
    }]));
    const originalFetch = globalThis.fetch;
    globalThis.fetch = () => assert.fail("startup must not contact Notion or GitHub");
    t.after(() => { globalThis.fetch = originalFetch; });
    const source = path.resolve("apps/desktop/main/src/main.cjs"), localRequire = createRequire(source);
    const app = { isPackaged: false, getPath: name => { assert.equal(name, "userData"); return f.stateDirectory; },
      getVersion: () => "1.0.1", once() {} };
    let startup, updateStarts = 0;
    const requireFn = name => {
      if (name === "electron") return { app, dialog: {} };
      // Select a disposable normal profile: QA seeding would overwrite the legacy fixture.
      if (name === "./launch-profile.cjs") return { configureLaunchProfile: () => ({ qa: false }) };
      if (name === "./sync-runtime.cjs") return { createSyncRuntime: options => ({
        ...localRequire(name).createSyncRuntime({ ...options, credentialStore }),
        // Native recovery is covered by storage tests and the packaged launch;
        // isolate that boundary so this test does not compile a development helper.
        recoverStartup: async () => {},
        getCleanupStatus: async () => ({ candidates: [], pendingCount: 0 }),
      }) };
      if (name === "./app-lifecycle.cjs") return { installApplicationLifecycle: options => ({ start() {
        startup = options.initializeServices().then(value => { services = value; return value; });
        return startup;
      } }) };
      if (name === "./update-checker.cjs") return { createUpdateChecker: () => ({ start() { updateStarts++; }, stop() {} }) };
      if (/ipc\.cjs$/.test(name)) return new Proxy({}, { get: () => () => {} });
      return localRequire(name);
    };
    vm.runInNewContext(await fs.readFile(source, "utf8"), { module: { exports: {} }, require: requireFn,
      process: { resourcesPath: undefined }, console });
    if (shape === "malformed") {
      await assert.rejects(startup, { code: "MALFORMED_SETTINGS" });
      assert.equal(updateStarts, 0);
    } else {
      await startup;
      await services.coordinator.start();
      await services.coordinator.whenIdle();
      assert.equal(services.coordinator.isRunning(), true);
      assert.equal(updateStarts, 1);
      const settings = await services.repository.load();
      if (shape === "fresh") assert.deepEqual(settings.projects, []);
      else assert.deepEqual(settings, f.canonical);
    }
    assert.deepEqual(credentialCalls, []);
    assert.deepEqual(await fileInventory(root), before);
  });
}
