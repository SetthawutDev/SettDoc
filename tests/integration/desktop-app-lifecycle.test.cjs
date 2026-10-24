"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { installApplicationLifecycle } = require("../../code/apps/desktop/main/src/app-lifecycle.cjs");
const { deriveMenuStatus } = require("../../code/apps/desktop/main/src/menu-bar.cjs");
const { validateLifecycleCommand } = require("../../code/packages/shared-contracts/src/desktop-lifecycle.cjs");
function deferred() { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; }
function prevented(target, name) {
  const event = { prevented: false, preventDefault() { this.prevented = true; } };
  target.emit(name, event);
  return event.prevented;
}
function harness(options = {}) {
  const windows = [], trays = [], calls = [], handlers = new Map();
  class Window extends EventEmitter {
    constructor(config) {
      super(); windows.push(this); this.config = config; this.visible = config.show; this.destroyed = false;
      this.webContents = { isDestroyed: () => this.destroyed, send: (...args) => calls.push(["send", ...args]) };
    }
    setBackgroundColor(color) { this.backgroundColor = color; }
    loadURL(url) { calls.push(["loadURL", url]); return Promise.resolve(); }
    loadFile(file) { calls.push(["loadFile", file]); return Promise.resolve(); }
    isDestroyed() { return this.destroyed; }
    isMinimized() { return this.minimized; }
    restore() { this.minimized = false; calls.push(["restore"]); }
    show() { this.visible = true; calls.push(["show"]); }
    focus() { calls.push(["focus"]); }
    hide() { this.visible = false; calls.push(["hide"]); }
    close() { if (!prevented(this, "close")) { this.destroyed = true; this.emit("closed"); } }
  }
  class Tray extends EventEmitter {
    constructor(image) { super(); this.image = image; trays.push(this); if (options.trayFails) throw new Error("unavailable"); }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; calls.push(["destroyTray"]); }
    setToolTip(text) { this.tooltip = text; }
    popUpContextMenu(menu) { this.menu = menu; }
  }
  const app = new EventEmitter();
  Object.assign(app, {
    requestSingleInstanceLock: () => options.lock !== false,
    whenReady: async () => {},
    getLoginItemSettings: () => ({ openAtLogin: false, wasOpenedAtLogin: options.login === true }),
    setLoginItemSettings: (settings) => calls.push(["login", settings]),
    quit() { calls.push(["quit"]); if (!prevented(app, "before-quit")) { this.exited = true; windows.forEach((window) => window.close()); } },
  });
  const settings = { startAtLogin: true, connection: { status: "connected" }, mainFolder: __dirname,
    globallyPaused: false, projects: [{ rootPageId: "a" }, { rootPageId: "b" }] };
  const active = new Set();
  const coordinator = {
    running: false, starts: 0, stopped: false,
    async start() { this.starts++; this.running = true; if (options.startFails) { this.running = false; throw new Error("start failed"); } },
    isRunning() { return this.running; },
    async shutdown() { calls.push(["shutdown"]); this.running = false; this.stopped = true; await options.drain; calls.push(["drained"]); },
    isStorageChanging: () => options.storageBusy === true,
    isProjectRemoving: (key) => key === options.removing,
    getProjectState: (key) => ({ activity: active.has(key) ? "syncing" : "idle" }),
    async runProject(input) { calls.push(["run", input]); active.add(input.projectKey); options.onRun?.(); await options.runGate; active.delete(input.projectKey); },
  };
  const repository = { load: async () => settings };
  let initializes = 0;
  const nativeTheme = Object.assign(new EventEmitter(), { shouldUseDarkColors: options.dark === true });
  const electron = { nativeTheme, app, BrowserWindow: Window, Tray, ipcMain: { handle: (key, handler) => handlers.set(key, handler) },
    Menu: { buildFromTemplate: (template) => template, setApplicationMenu: (menu) => { electron.applicationMenu = menu; } },
    nativeImage: { createFromPath: (file) => ({ file, setTemplateImage: (value) => calls.push(["template", value]) }) } };
  const lifecycle = installApplicationLifecycle({ electron, platform: "darwin", initializeServices: async () => {
    initializes++; return { coordinator, repository, widget: options.widget };
  } });
  return { lifecycle, app, windows, trays, calls, settings, active, coordinator, handlers, electron, initializes: () => initializes };
}

test("manual startup initializes one runtime/coordinator/menu/window even when called concurrently", async () => {
  const h = harness();
  await Promise.all([h.lifecycle.start(), h.lifecycle.start()]);
  assert.equal(h.initializes(), 1); assert.equal(h.coordinator.starts, 1);
  assert.equal(h.trays.length, 1); assert.equal(h.windows.length, 1);
  assert.equal(h.windows[0].visible, true);
  assert.equal(h.windows[0].config.webPreferences.sandbox, true);
  assert.deepEqual(h.calls.find((call) => call[0] === "login"), ["login", { openAtLogin: true }]);
});
test("lock loser quits before creating services, IPC, windows, or tray", () => {
  const h = harness({ lock: false });
  assert.equal(h.lifecycle, null); assert.equal(h.app.exited, true); assert.equal(h.initializes(), 0);
  assert.equal(h.handlers.size, 0); assert.equal(h.windows.length, 0); assert.equal(h.trays.length, 0);
});
test("second instance restores/focuses existing window without new services", async () => {
  const h = harness(); await h.lifecycle.start(); h.windows[0].hide(); h.windows[0].minimized = true;
  h.app.emit("second-instance");
  assert.equal(h.windows[0].visible, true); assert.equal(h.windows[0].minimized, false);
  assert.equal(h.calls.at(-1)[0], "focus"); assert.equal(h.initializes(), 1);
  assert.equal(h.windows.length, 1); assert.equal(h.trays.length, 1);
});
test("early second launch survives login-item startup", async () => {
  const h = harness({ login: true }); h.app.emit("second-instance"); await h.lifecycle.start();
  assert.equal(h.windows[0].visible, true); assert.equal(h.initializes(), 1);
});
test("widget link opens the app for cold and warm launches without starting sync", async () => {
  for (const cold of [false, true]) {
    const widget = { openURL: "docnest-fixture-only://open", start: async () => {}, close: async () => {} };
    const h = harness({ login: true, widget });
    const event = { preventDefault() {} };
    if (cold) h.app.emit("open-url", event, widget.openURL);
    await h.lifecycle.start();
    if (!cold) { assert.equal(h.windows.length, 0); h.app.emit("open-url", event, widget.openURL); }
    assert.equal(h.windows[0].visible, true);
    h.windows[0].hide();
    h.app.emit("open-url", event, "docnest-fixture-only://sync");
    assert.equal(h.windows[0].visible, false);
    assert.equal(h.calls.some(call => call[0] === "run"), false);
  }
});
test("widget startup cannot delay app UI and final publication follows sync drain", async () => {
  let closed = false, h;
  const widget = { openURL: "docnest-fixture-only://open", start: () => new Promise(() => {}),
    close: async () => { assert.equal(h.coordinator.stopped, true); assert.notEqual(h.app.exited, true); closed = true; } };
  h = harness({ widget });
  await h.lifecycle.start();
  assert.equal(h.windows[0].visible, true);
  h.lifecycle.requestQuit();
  await h.lifecycle.perform({ type: "quitAndStopSyncing" });
  assert.equal(closed, true); assert.equal(h.app.exited, true);
});
test("normal close only hides; active synchronization, scheduling and menu survive without UI-10", async () => {
  const h = harness(); await h.lifecycle.start(); h.active.add("a"); h.windows[0].close();
  assert.equal(h.windows[0].visible, false); assert.equal(h.windows[0].destroyed, false);
  assert.equal(h.coordinator.running, true); assert.equal(h.coordinator.stopped, false); assert.equal(h.active.has("a"), true);
  assert.equal(h.lifecycle.getMenuBar().available(), true); assert.equal(h.lifecycle.getSnapshot(), null);
  assert.equal(h.calls.some((call) => call[0] === "quit"), false);
});
test("activation restores and recreates only the UI when necessary", async () => {
  const h = harness(); await h.lifecycle.start(); h.windows[0].hide(); h.app.emit("activate");
  assert.equal(h.windows.length, 1); assert.equal(h.windows[0].visible, true);
  h.windows[0].destroyed = true; h.windows[0].emit("closed"); h.app.emit("activate");
  assert.equal(h.windows.length, 2); assert.equal(h.windows[1].visible, true);
  assert.equal(h.initializes(), 1); assert.equal(h.coordinator.starts, 1); assert.equal(h.trays.length, 1);
});
test("native menu contains exactly status, separators and three approved actions; Open App focuses", async () => {
  const h = harness(); await h.lifecycle.start();
  const menu = await h.lifecycle.getMenuBar().refresh();
  assert.deepEqual(menu.map((item) => item.label ?? item.type), ["DocNest — Connected", "separator", "Sync All", "Open App", "separator", "Quit"]);
  assert.equal(menu[0].enabled, false); assert.equal(menu[2].enabled, true);
  h.windows[0].hide(); menu[3].click(); assert.equal(h.windows[0].visible, true);
  assert.equal(h.calls.at(-1)[0], "focus"); assert.equal(h.windows.length, 1);
});
test("menu Sync All submits registry identities serially through existing Incremental flow and blocks repeat", async () => {
  const gate = deferred(); const started = deferred(); const h = harness({ runGate: gate.promise, onRun: started.resolve }); await h.lifecycle.start();
  const first = h.lifecycle.getMenuBar().syncAll();
  await started.promise;
  await h.lifecycle.getMenuBar().syncAll();
  assert.equal((await h.lifecycle.getMenuBar().refresh())[2].enabled, false);
  assert.equal(h.calls.filter((call) => call[0] === "run").length, 1);
  gate.resolve(); await first;
  assert.deepEqual(h.calls.filter((call) => call[0] === "run").map((call) => call[1]), [
    { projectKey: "a", mode: "incremental" }, { projectKey: "b", mode: "incremental" },
  ]);
  assert.equal(h.windows.length, 1); assert.equal(h.lifecycle.getSnapshot(), null);
});
test("incompatible Sync All is disabled and blocked, while active/removing projects are skipped", async () => {
  const h = harness({ storageBusy: true }); await h.lifecycle.start();
  assert.equal((await h.lifecycle.getMenuBar().refresh())[2].enabled, false);
  await h.lifecycle.getMenuBar().syncAll(); assert.equal(h.calls.some((call) => call[0] === "run"), false);
  const other = harness({ removing: "b" }); await other.lifecycle.start(); other.active.add("a");
  assert.equal((await other.lifecycle.getMenuBar().refresh())[2].enabled, false);
  await other.lifecycle.getMenuBar().syncAll(); assert.equal(other.calls.some((call) => call[0] === "run"), false);
});
for (const [name, change, expected] of [
  ["sync", (h) => h.active.add("a"), "Syncing"],
  ["pause", (h) => { h.settings.globallyPaused = true; h.active.add("a"); }, "Paused"],
  ["storage", (h) => { h.settings.mainFolder = "/does-not-exist-docnest-i27"; }, "Storage Unavailable"],
  ["connection", (h) => { h.settings.connection.status = "disconnected"; }, "Disconnected"],
  ["background", (h) => { h.coordinator.running = false; }, "Unable to Start"],
]) test(`native status refresh reflects ${name}`, async () => {
  const h = harness(); await h.lifecycle.start(); change(h);
  assert.equal((await h.lifecycle.getMenuBar().refresh())[0].label, `DocNest — ${expected}`);
});
test("status precedence does not invent connectivity or treat pause as a manual sync prohibition", () => {
  const input = { running: true, settings: { connection: { status: "connected" }, globallyPaused: true }, storage: true, syncing: true };
  assert.equal(deriveMenuStatus(input), "paused"); input.storage = false;
  assert.equal(deriveMenuStatus(input), "storageUnavailable"); input.settings.connection.status = "disconnected";
  assert.equal(deriveMenuStatus(input), "disconnected"); input.running = false;
  assert.equal(deriveMenuStatus(input), "unableToStart");
});
test("Menu Bar Quit and standard Cmd+Q request UI-10; cancel leaves services running", async () => {
  const h = harness(); await h.lifecycle.start(); h.windows[0].hide();
  (await h.lifecycle.getMenuBar().refresh())[5].click();
  assert.deepEqual(h.lifecycle.getSnapshot(), { phase: "awaitingChoice" }); assert.equal(h.windows[0].visible, true);
  await h.lifecycle.perform({ type: "cancel" }); assert.equal(h.lifecycle.getSnapshot(), null);
  assert.equal(prevented(h.app, "before-quit"), true); assert.equal(h.lifecycle.getSnapshot().phase, "awaitingChoice");
  await h.lifecycle.perform({ type: "cancel" });
  h.electron.applicationMenu[0].submenu[0].click();
  assert.equal(h.electron.applicationMenu[0].submenu[0].accelerator, "CommandOrControl+Q");
  assert.equal(h.lifecycle.getSnapshot().phase, "awaitingChoice"); assert.equal(h.coordinator.running, true);
});
test("Continue confirms coordinator and tray before hiding, without stopping or pausing", async () => {
  const h = harness(); await h.lifecycle.start(); h.lifecycle.requestQuit();
  await h.lifecycle.perform({ type: "continueInBackground" });
  assert.equal(h.windows[0].visible, false); assert.equal(h.coordinator.running, true);
  assert.equal(h.coordinator.stopped, false); assert.equal(h.settings.globallyPaused, false);
  const phases = h.calls.filter((call) => call[0] === "send").map((call) => call[2]?.phase);
  assert.ok(phases.indexOf("continued") > phases.indexOf("continuing"));
  assert.ok(h.calls.findIndex((call) => call[0] === "hide") > h.calls.findIndex((call) => call[2]?.phase === "continued"));
});
for (const failure of ["coordinator", "tray"]) test(`failed ${failure} confirmation leaves visible recovery and supports retry/cancel`, async () => {
  const h = harness(); await h.lifecycle.start(); h.lifecycle.requestQuit();
  if (failure === "coordinator") h.coordinator.running = false; else h.trays[0].destroyed = true;
  await h.lifecycle.perform({ type: "continueInBackground" });
  assert.equal(h.windows[0].visible, true); assert.equal(h.lifecycle.getSnapshot().phase, "unableToStart");
  h.coordinator.running = true; h.trays[0].destroyed = false;
  await h.lifecycle.perform({ type: "retryContinueInBackground" });
  assert.equal(h.windows[0].visible, false); assert.equal(h.lifecycle.getSnapshot(), null);
});
test("confirmed Quit waits for drain, removes tray then quits once without recursive UI-10", async () => {
  const gate = deferred(); const h = harness({ drain: gate.promise }); await h.lifecycle.start(); h.lifecycle.requestQuit();
  const quitting = h.lifecycle.perform({ type: "quitAndStopSyncing" });
  await Promise.resolve(); h.app.quit(); // Another Cmd+Q while the drain is active is prevented.
  assert.equal(h.app.exited, undefined); assert.equal(h.trays[0].destroyed, undefined);
  assert.equal(h.lifecycle.getSnapshot().phase, "stopping");
  await h.lifecycle.perform({ type: "cancel" }); assert.equal(h.lifecycle.getSnapshot().phase, "stopping");
  gate.resolve(); await quitting;
  assert.equal(h.lifecycle.isConfirmedQuit(), true); assert.equal(h.app.exited, true);
  assert.equal(h.trays[0].destroyed, true); assert.equal(h.windows[0].destroyed, true);
  assert.ok(h.calls.findIndex((call) => call[0] === "destroyTray") > h.calls.findIndex((call) => call[0] === "drained"));
  assert.equal(h.calls.filter((call) => call[2]?.phase === "awaitingChoice").length, 1);
});
test("login launch initializes services/menu without showing/focusing a window", async () => {
  const h = harness({ login: true }); await h.lifecycle.start();
  assert.equal(h.windows.length, 0); assert.equal(h.coordinator.running, true); assert.equal(h.trays.length, 1);
  h.app.emit("activate"); assert.equal(h.windows.length, 1); assert.equal(h.initializes(), 1);
});
test("login launch with unavailable background preserves the recovery window", async () => {
  const h = harness({ login: true, startFails: true }); await h.lifecycle.start();
  assert.equal(h.windows[0].visible, true); assert.equal((await h.lifecycle.getMenuBar().refresh())[0].label, "DocNest — Unable to Start");
});
test("lifecycle IPC accepts only the owning main renderer and exact approved commands", async () => {
  const h = harness(); await h.lifecycle.start(); h.lifecycle.requestQuit();
  assert.throws(() => h.handlers.get("docnest:lifecycle:get")({ sender: {} }), /Unavailable/);
  assert.equal(h.handlers.get("docnest:lifecycle:get")({ sender: h.windows[0].webContents }).phase, "awaitingChoice");
  assert.throws(() => validateLifecycleCommand({ type: "cancel", extra: true }), TypeError);
  assert.throws(() => validateLifecycleCommand({ type: "quit" }), TypeError);
  await h.handlers.get("docnest:lifecycle:perform")({ sender: h.windows[0].webContents }, { type: "cancel" });
  assert.equal(h.lifecycle.getSnapshot(), null);
});

for (const dark of [false, true]) test(`system appearance initializes ${dark ? "Dark" : "Light"} native window`, async () => {
  const h = harness({ dark }); await h.lifecycle.start();
  assert.equal(h.electron.nativeTheme.themeSource, "system");
  assert.equal(h.windows[0].config.backgroundColor, dark ? "#121316" : "#f5f6f8");
  assert.equal(h.windows[0].config.minWidth, 760); assert.equal(h.windows[0].config.minHeight, 600);
});
test("appearance tracks hidden operation and recreated windows without restarting services or menus", async () => {
  const h = harness(); await h.lifecycle.start(); h.windows[0].hide();
  h.electron.nativeTheme.shouldUseDarkColors = true; h.electron.nativeTheme.emit("updated");
  assert.equal(h.windows[0].backgroundColor, "#121316"); assert.equal(h.windows[0].visible, false);
  h.windows[0].destroyed = true; h.windows[0].emit("closed");
  h.electron.nativeTheme.shouldUseDarkColors = false; h.electron.nativeTheme.emit("updated");
  h.app.emit("activate"); assert.equal(h.windows[1].config.backgroundColor, "#f5f6f8");
  assert.equal(h.initializes(), 1); assert.equal(h.coordinator.starts, 1); assert.equal(h.trays.length, 1);
  assert.equal((await h.lifecycle.getMenuBar().refresh())[3].label, "Open App");
  h.app.emit("will-quit"); assert.equal(h.electron.nativeTheme.listenerCount("updated"), 0);
});
test("login launch without a window uses latest appearance when first opened", async () => {
  const h = harness({ login: true }); await h.lifecycle.start();
  h.electron.nativeTheme.shouldUseDarkColors = true; h.electron.nativeTheme.emit("updated");
  assert.equal(h.windows.length, 0); h.app.emit("activate");
  assert.equal(h.windows[0].config.backgroundColor, "#121316"); assert.equal(h.initializes(), 1);
});
