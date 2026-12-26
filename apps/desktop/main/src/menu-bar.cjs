/*
 * Purpose: Projects sanitized app state into the macOS menu and routes user intents to application owners.
 * Used by:
 *   - apps/desktop/main/src/app-lifecycle.cjs
 *   - tests/integration/desktop-app-lifecycle.test.cjs
 */
"use strict";
const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const path = require("node:path");

const STATUS_LABELS = Object.freeze({
  connected: "Connected", syncing: "Syncing", paused: "Paused", offline: "Offline",
  storageUnavailable: "Storage Unavailable", disconnected: "Disconnected", unableToStart: "Unable to Start",
});
async function storageAvailable(directory) {
  if (!directory) return false;
  try { return (await fs.stat(directory)).isDirectory() && await fs.access(directory, constants.W_OK).then(() => true); }
  catch { return false; }
}
function deriveMenuStatus({ running, settings, storage, syncing }) {
  if (!running) return "unableToStart";
  if (settings.connection.status !== "connected") return "disconnected";
  if (!storage) return "storageUnavailable";
  if (settings.globallyPaused) return "paused";
  if (syncing) return "syncing";
  // No canonical live offline signal exists. Historical failures are not connectivity.
  return "connected";
}
function createNativeMenuBar({ Tray, Menu, nativeImage, coordinator, repository, openApp, requestQuit, checkStorage = storageAvailable }) {
  let tray;
  let syncAllPending = false;
  let destroyed = false;
  let menu;
  function eligible(project) {
    return coordinator.getProjectState(project.rootPageId).activity === "idle"
      && !coordinator.isProjectRemoving(project.rootPageId);
  }
  async function state() {
    const settings = await repository.load();
    const storage = await checkStorage(settings.mainFolder);
    const running = coordinator.isRunning() && !destroyed;
    const status = deriveMenuStatus({ running, settings, storage,
      syncing: settings.projects.some((project) => coordinator.getProjectState(project.rootPageId).activity !== "idle") });
    return { settings, status, enabled: running && storage && settings.connection.status === "connected"
      && !syncAllPending && !coordinator.isStorageChanging() && settings.projects.some(eligible) };
  }
  async function syncAll() {
    if (syncAllPending || destroyed) return;
    syncAllPending = true;
    try {
      const current = await state();
      if (!coordinator.isRunning() || coordinator.isStorageChanging()
        || current.settings.connection.status !== "connected" || !await checkStorage(current.settings.mainFolder)) return;
      // Match Dashboard's serial submission and preserve manual-sync pause semantics.
      for (const project of current.settings.projects) {
        if (!coordinator.isRunning() || coordinator.isStorageChanging()) break;
        if (!eligible(project)) continue;
        await coordinator.runProject({ projectKey: project.rootPageId, mode: "incremental" }).catch(() => {});
      }
    } catch { /* A later menu opening refreshes availability from authoritative state. */ }
    finally { syncAllPending = false; }
  }
  async function refresh() {
    if (!available()) return null;
    let current;
    try { current = await state(); }
    catch { current = { status: "unableToStart", enabled: false }; }
    if (!available()) return null;
    menu = Menu.buildFromTemplate([
      { label: `SettDoc — ${STATUS_LABELS[current.status]}`, enabled: false },
      { type: "separator" },
      { label: "Sync All", enabled: current.enabled, click: () => { void syncAll(); } },
      { label: "Open App", click: openApp },
      { type: "separator" },
      { label: "Quit", click: requestQuit },
    ]);
    tray.setToolTip(`SettDoc — ${STATUS_LABELS[current.status]}`);
    return menu;
  }
  const available = () => Boolean(tray && !tray.isDestroyed() && !destroyed);
  function create() {
    if (available()) return;
    destroyed = false;
    const image = nativeImage.createFromPath(path.join(__dirname, "../assets/MenuBarTemplate.png"));
    image.setTemplateImage(true);
    tray = new Tray(image);
    // Refresh authoritative state before presenting either native click menu.
    const openMenu = async () => {
      const current = await refresh();
      if (current && available()) tray.popUpContextMenu(current);
    };
    tray.on("click", () => { void openMenu(); });
    tray.on("right-click", () => { void openMenu(); });
  }
  return { create, refresh, available, syncAll, destroy() { destroyed = true; if (tray && !tray.isDestroyed()) tray.destroy(); } };
}
module.exports = { createNativeMenuBar, deriveMenuStatus, storageAvailable };
