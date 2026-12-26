/*
 * Purpose: Checks desktop qa launch behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const { configureLaunchProfile } = require("../../apps/desktop/main/src/launch-profile.cjs");
const { MacOSKeychainCredentialStore } = require("../../packages/platform-macos/src/macos-keychain-credential-store.cjs");
const { SettingsRepository } = require("../../packages/storage/src/settings-repository.cjs");
function temporary(t) {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "docnest-qa-verification-")));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}
function appFor(directory) {
  const paths = { userData: path.join(directory, "production") };
  return { paths, isReady: () => false, getPath: (name) => paths[name], setPath: (name, value) => { paths[name] = value; },
    setAppLogsPath: (value) => { paths.logs = value; } };
}

test("normal launch performs no QA filesystem or Electron path work", () => {
  const app = { isPackaged: false };
  assert.deepEqual(configureLaunchProfile({ app, argv: ["electron", "."], temporaryDirectory: "/nonexistent" }), { qa: false });
});
test("QA profile is fresh, private, canonical and isolated on every launch", t => {
  const directory = temporary(t), app = appFor(directory);
  const first = configureLaunchProfile({ app, argv: ["electron", ".", "--qa"], temporaryDirectory: directory });
  assert.equal(first.qa, true);
  assert.equal(app.getPath("userData"), first.userData);
  assert.equal(fs.statSync(first.root).mode & 0o777, 0o700);
  for (const name of ["userData", "sessionData", "logs", "crashDumps", "mirrorRoot"]) {
    assert.ok(first[name].startsWith(first.root + path.sep));
    assert.deepEqual(fs.readdirSync(first[name]), []);
  }
  fs.writeFileSync(path.join(first.userData, "settings.json"), "synthetic old QA settings");
  const second = configureLaunchProfile({ app: appFor(directory), argv: ["--qa"], temporaryDirectory: directory });
  assert.notEqual(first.userData, second.userData);
  assert.notEqual(first.keychainService, second.keychainService);
  assert.notEqual(first.keychainService, "DocNest");
  assert.deepEqual(fs.readdirSync(second.userData), []);
  assert.equal(JSON.parse(fs.readFileSync(path.join(first.root, "launch-profile.json"))).userData, first.userData);
});
test("QA profile fails closed if Electron is ready or does not honor selected paths", t => {
  const directory = temporary(t);
  assert.throws(() => configureLaunchProfile({ app: { isReady: () => true }, argv: ["--qa"], temporaryDirectory: directory }), /before Electron/);
  const app = appFor(directory); app.setPath = () => {};
  assert.throws(() => configureLaunchProfile({ app, argv: ["--qa"], temporaryDirectory: directory }));
});
test("QA Keychain read/store/delete uses only the QA service; normal identity remains unchanged", async () => {
  const values = new Map([["DocNest", "synthetic-production-token"]]), requests = [];
  const executor = { async execute(request) {
    const args = request.args, service = args[args.indexOf("-s") + 1]; requests.push(service);
    if (args[0] === "add-generic-password") values.set(service, args[args.indexOf("-w") + 1]);
    if (args[0] === "delete-generic-password") values.delete(service);
    return { exitCode: args[0] === "find-generic-password" && !values.has(service) ? 44 : 0,
      stdout: args[0] === "find-generic-password" ? values.get(service) ?? "" : "", stderr: "" };
  } };
  const qa = new MacOSKeychainCredentialStore({ executor, service: "DocNest QA synthetic-profile" });
  await assert.rejects(qa.readToken(), { code: "CREDENTIAL_NOT_FOUND" });
  await qa.storeToken("synthetic-qa-token"); assert.equal(await qa.readToken(), "synthetic-qa-token");
  await qa.deleteToken();
  assert.ok(requests.every(service => service === "DocNest QA synthetic-profile"));
  assert.equal(values.get("DocNest"), "synthetic-production-token");
  assert.equal(await new MacOSKeychainCredentialStore({ executor }).readToken(), "synthetic-production-token");
  for (const service of ["", " ", "bad\nidentity", "x".repeat(129)]) assert.throws(() => new MacOSKeychainCredentialStore({ executor, service }));
});
function loadMain(requireFn) {
  const source = path.resolve("apps/desktop/main/src/main.cjs"), module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(source, "utf8"), { module, require: requireFn, process: { resourcesPath: undefined }, console: { info() {} } });
}
test("entry point aborts before loading any service when profile selection fails", () => {
  const imports = [];
  assert.throws(() => loadMain(name => {
    imports.push(name);
    if (name === "electron") return { app: {} };
    if (name === "./launch-profile.cjs") return { configureLaunchProfile() { throw new Error("isolation failed"); } };
    assert.fail("a service was loaded before isolation");
  }), /isolation failed/);
  assert.deepEqual(imports, ["electron", "./launch-profile.cjs"]);
});
test("real main wiring initializes only blank QA repositories, shares QA credentials and starts no sync", async t => {
  const directory = temporary(t), app = appFor(directory);
  let profile, startup, services, runtimeCredentials, settingsOptions, addProjectOptions, reads = 0, updateStarts = 0;
  app.getVersion = () => "1.0.1";
  app.once = () => {};
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => assert.fail("QA startup must not contact Notion");
  t.after(() => { globalThis.fetch = originalFetch; services?.coordinator.stop(); });
  const source = path.resolve("apps/desktop/main/src/main.cjs"), localRequire = createRequire(source);
  loadMain(name => {
    if (name === "electron") return { app, dialog: {} };
    if (name === "./launch-profile.cjs") return { configureLaunchProfile() {
      profile = configureLaunchProfile({ app, argv: ["--qa"], temporaryDirectory: directory }); return profile;
    } };
    assert.ok(profile?.qa, "profile must be selected before importing service modules");
    if (name.endsWith("security-command-executor.cjs")) return { createSecurityCommandExecutor: () => ({ execute: async () => { reads++; assert.fail("QA startup must not read any Keychain item"); } }) };
    if (name === "./sync-runtime.cjs") return { createSyncRuntime(options) {
      runtimeCredentials = options.credentialStore;
      assert.equal(options.stateDirectory, profile.userData);
      return localRequire(name).createSyncRuntime(options);
    } };
    if (name === "./app-lifecycle.cjs") return { installApplicationLifecycle(options) {
      assert.equal(options.qaMode, true);
      return { start() { startup = options.initializeServices().then(value => { services = value; }); return startup; } };
    } };
    if (name === "./add-project-ipc.cjs") return { registerAddProjectIpc(options) { addProjectOptions = options; } };
    if (name === "./settings-ipc.cjs") return { registerSettingsIpc(options) { settingsOptions = options; } };
    if (name === "./update-checker.cjs") return { createUpdateChecker(options) {
      assert.equal(options.currentVersion, app.getVersion());
      return { start() { updateStarts++; }, stop() {} };
    } };
    if (/ipc\.cjs$/.test(name)) return new Proxy({}, { get: () => () => {} });
    return localRequire(name);
  });
  await startup;
  const settings = await services.repository.load();
  assert.equal(settings.globallyPaused, true);
  assert.deepEqual(settings.projects, []);
  assert.equal(settings.connection.status, "disconnected");
  assert.equal(settings.mainFolder, profile.mirrorRoot);
  assert.deepEqual(fs.readdirSync(profile.mirrorRoot), []);
  assert.equal(runtimeCredentials.service, profile.keychainService);
  assert.equal(settingsOptions.credentialStore, runtimeCredentials);
  assert.equal(addProjectOptions.credentialStore, runtimeCredentials);
  assert.equal(settingsOptions.qaMode, true);
  assert.equal(updateStarts, 1);
  await services.coordinator.start(); await services.coordinator.whenIdle();
  assert.equal(reads, 0);
  assert.equal(app.getPath("userData"), profile.userData);
  const state = await new SettingsRepository({ stateDirectory: profile.userData }).load();
  assert.deepEqual(state.projects, []);
});


test("QA Settings cannot change native login preferences or the saved startup choice", async t => {
  const directory = temporary(t), handlers = new Map();
  const source = path.resolve("apps/desktop/main/src/settings-ipc.cjs"), localRequire = createRequire(source), module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(source, "utf8"), { module, require: name => name === "electron" ? {
    app: { getPath: () => directory, getVersion: () => "0.0.0", setLoginItemSettings: () => assert.fail("QA must not write login items") },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
  } : localRequire(name) });
  module.exports.registerSettingsIpc({ qaMode: true, credentialStore: { storeToken: () => assert.fail("no token supplied") } });
  await assert.rejects(handlers.get("docnest:settings:perform")(null, { type: "setStartAtLogin", enabled: true }), /unavailable in QA/);
  assert.equal((await new SettingsRepository({ stateDirectory: directory }).load()).startAtLogin, false);
});


test("Add Project IPC uses the injected QA credential store without constructing the production store", async t => {
  const directory = temporary(t), handlers = new Map();
  const repository = new SettingsRepository({ stateDirectory: directory });
  await repository.setMainFolder(directory);
  await repository.setConnectionMetadata({ status: "connected", workspaceId: "synthetic-qa" });
  const source = path.resolve("apps/desktop/main/src/add-project-ipc.cjs"), localRequire = createRequire(source), module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(source, "utf8"), { module, URL, require: name => {
    if (name === "electron") return { app: { getPath: () => directory }, dialog: {}, ipcMain: { handle: (name, handler) => handlers.set(name, handler) } };
    if (name.endsWith("macos-keychain-credential-store.cjs")) return { MacOSKeychainCredentialStore: class { constructor() { assert.fail("QA must never fall back to production credentials"); } } };
    return localRequire(name);
  } });
  let reads = 0;
  module.exports.registerAddProjectIpc({ syncCoordinator: {}, credentialStore: { readToken: async () => { reads++; throw new Error("no QA token"); } } });
  await handlers.get("docnest:add-project:perform")(null, { type: "validateRoot", notionRootUrl: "https://www.notion.so/11111111111141118111111111111111" });
  assert.equal(reads, 1);
});

test("SettDoc installed branding reuses the DocNest profile without moving existing files", t => {
  const directory = temporary(t), original = path.join(directory, "DocNest");
  fs.mkdirSync(original);
  fs.writeFileSync(path.join(original, "settings.json"), JSON.stringify({ projects: [{ id: "synthetic-existing-project" }] }));
  const copy = path.join(directory, "upgrade-copy"); fs.cpSync(original, copy, { recursive: true });
  const paths = { appData: directory, userData: path.join(directory, "SettDoc"), sessionData: path.join(directory, "SettDoc") };
  const app = { isPackaged: true, getPath: name => paths[name], setPath: (name, value) => { paths[name] = value; } };
  configureLaunchProfile({ app, argv: [] });
  assert.equal(paths.userData, original);
  assert.equal(paths.sessionData, original);
  assert.equal(JSON.parse(fs.readFileSync(path.join(paths.userData, "settings.json"))).projects[0].id, "synthetic-existing-project");
  assert.deepEqual(fs.readFileSync(path.join(original, "settings.json")), fs.readFileSync(path.join(copy, "settings.json")));
  paths.userData = copy;
  configureLaunchProfile({ app, argv: [] });
  assert.equal(paths.userData, copy, "explicit disposable profile is preserved");
});
