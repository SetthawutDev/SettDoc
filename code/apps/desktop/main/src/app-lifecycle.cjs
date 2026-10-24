"use strict";
const { createMainWindowOwner } = require("./main-window.cjs");
const { createNativeMenuBar } = require("./menu-bar.cjs");
const { LIFECYCLE_IPC_CHANNELS, validateLifecycleCommand } = require("../../../../packages/shared-contracts/src/desktop-lifecycle.cjs");

function installApplicationLifecycle({ electron, initializeServices, platform = process.platform }) {
  const { app, BrowserWindow, ipcMain, Menu } = electron;
  // Acquire before initializing any application service or registering privileged IPC.
  if (!app.requestSingleInstanceLock()) { app.quit(); return null; }
  let confirmedQuit = false;
  let snapshot = null;
  let services;
  let menuBar;
  let startup;
  let pendingOpen = false;
  let pendingQuit = false;
  let readyForUI = false;
  let shutdown;
  let pendingWidgetURL;
  const windows = createMainWindowOwner({ BrowserWindow, nativeTheme: electron.nativeTheme, platform, canClose: () => confirmedQuit });
  function publish(next) {
    snapshot = next;
    const window = windows.get();
    if (window && !window.webContents.isDestroyed()) window.webContents.send(LIFECYCLE_IPC_CHANNELS.changed, snapshot);
  }
  function openApp() {
    if (confirmedQuit) return;
    if (!readyForUI) { pendingOpen = true; return; }
    windows.show();
  }
  function requestQuit() {
    if (confirmedQuit || shutdown) return;
    if (!readyForUI) { pendingQuit = true; pendingOpen = true; return; }
    windows.show();
    if (!snapshot) publish({ phase: "awaitingChoice" });
  }
  async function perform(input) {
    const command = validateLifecycleCommand(input);
    if (!snapshot || ["stopping", "continuing"].includes(snapshot.phase)) return snapshot;
    if (command.type === "cancel") { publish(null); return null; }
    if (command.type === "quitAndStopSyncing") {
      publish({ phase: "stopping" });
      shutdown = (async () => {
        await services.coordinator.shutdown();
        await services.widget?.close().catch(() => {});
        menuBar?.destroy();
        confirmedQuit = true;
        app.quit();
      })();
      try { await shutdown; }
      catch {
        // A rejected drain must never force termination of known writers.
        shutdown = undefined;
        windows.show();
        publish({ phase: "unableToStart" });
      }
      return snapshot;
    }
    publish({ phase: "continuing" });
    if (services.coordinator.isRunning() && menuBar?.available()) {
      publish({ phase: "continued" });
      windows.hide();
      publish(null);
    } else {
      windows.show();
      publish({ phase: "unableToStart" });
    }
    return snapshot;
  }
  function authorize(event) {
    if (event.sender !== windows.get()?.webContents) throw new Error("Unavailable lifecycle surface.");
  }
  ipcMain.handle(LIFECYCLE_IPC_CHANNELS.get, (event) => { authorize(event); return snapshot; });
  ipcMain.handle(LIFECYCLE_IPC_CHANNELS.perform, (event, input) => { authorize(event); return perform(input); });
  app.on("second-instance", openApp);
  app.on("open-url", (event, url) => {
    if (!readyForUI) { pendingWidgetURL = url; event.preventDefault(); return; }
    if (services.widget && url === services.widget.openURL) { event.preventDefault(); openApp(); }
  });
  app.on("activate", () => { if (readyForUI) openApp(); });
  app.on("before-quit", (event) => {
    if (confirmedQuit) return;
    event.preventDefault();
    requestQuit();
  });
  app.on("window-all-closed", () => { if (platform !== "darwin" && !confirmedQuit) requestQuit(); });
  app.once("will-quit", () => windows.dispose());

  function start() {
    if (startup) return startup;
    startup = (async () => {
      await app.whenReady();
      // Read launch origin before reconciling the saved login-item preference.
      let login = {};
      try { if (platform === "darwin") login = app.getLoginItemSettings(); }
      catch { /* A login-item query failure must not prevent a manual launch. */ }
      services = await initializeServices();
      try {
        const settings = await services.repository.load();
        if (platform === "darwin" && login.openAtLogin !== settings.startAtLogin) {
          app.setLoginItemSettings({ openAtLogin: settings.startAtLogin });
        }
      } catch { /* Retain the saved preference and the visible recovery surface. */ }
      await services.coordinator.start().catch(() => {});
      void services.widget?.start().catch(() => {});
      menuBar = createNativeMenuBar({ ...electron, coordinator: services.coordinator,
        repository: services.repository, openApp, requestQuit });
      try { menuBar.create(); await menuBar.refresh(); } catch { /* Keep the visible recovery surface. */ }
      Menu.setApplicationMenu(Menu.buildFromTemplate([
        { label: "DocNest", submenu: [{ label: "Quit DocNest", accelerator: "CommandOrControl+Q", click: requestQuit }] },
        { role: "editMenu" }, { role: "windowMenu" },
      ]));
      readyForUI = true;
      if (services.widget && pendingWidgetURL === services.widget.openURL) pendingOpen = true;
      if (!login.wasOpenedAtLogin || pendingOpen || !services.coordinator.isRunning() || !menuBar.available()) windows.show();
      if (pendingQuit) requestQuit();
    })();
    return startup;
  }
  return { start, windows, openApp, requestQuit, perform, getSnapshot: () => snapshot,
    getMenuBar: () => menuBar, isConfirmedQuit: () => confirmedQuit };
}
module.exports = { installApplicationLifecycle };
