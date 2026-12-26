/*
 * Purpose: Exposes the narrow desktop bridge to the isolated renderer and routes calls/events through named IPC channels.
 * Used by:
 *   - apps/desktop/main/src/main-window.cjs
 *   - apps/desktop/renderer/src/app/DocNestApp.tsx
 *   - apps/desktop/renderer/src/components/SyncScheduleCountdown.tsx
 *   - apps/desktop/renderer/src/features/dashboard/Dashboard.tsx
 *   - tests/integration/desktop-conflicts.test.cjs
 *   - tests/integration/desktop-start-at-login.test.cjs
 *   - tests/integration/desktop-sync-schedule.test.cjs
 *   - tests/integration/desktop-update-checker.test.cjs
 */
"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("docnest", {
  syncSchedule: {
    getSnapshot: () => ipcRenderer.invoke("docnest:sync-schedule:get"),
  },
  lifecycle: {
    getSnapshot: () => ipcRenderer.invoke("docnest:lifecycle:get"),
    perform: (command) => ipcRenderer.invoke("docnest:lifecycle:perform", command),
    subscribe: (listener) => {
      const handler = (_event, snapshot) => listener(snapshot);
      ipcRenderer.on("docnest:lifecycle:changed", handler);
      return () => ipcRenderer.removeListener("docnest:lifecycle:changed", handler);
    },
  },
  storageChange: {
    getSnapshot: () => ipcRenderer.invoke("docnest:storage-change:get"),
    perform: (command) => ipcRenderer.invoke("docnest:storage-change:perform", command),
  },
  sync: {
    getSnapshot: (projectKey) => ipcRenderer.invoke("docnest:sync:get", projectKey),
    perform: (command) => ipcRenderer.invoke("docnest:sync:perform", command),
  },
  addProject: {
    getSnapshot: () => ipcRenderer.invoke("docnest:add-project:get"),
    perform: (command) => ipcRenderer.invoke("docnest:add-project:perform", command),
  },
  settings: {
    subscribeUpdates: (listener) => {
      const handler = (_event, updates) => listener(updates);
      ipcRenderer.on("docnest:settings:updates-changed", handler);
      return () => ipcRenderer.removeListener("docnest:settings:updates-changed", handler);
    },
    getSnapshot: () => ipcRenderer.invoke("docnest:settings:get"),
    perform: (command) => ipcRenderer.invoke("docnest:settings:perform", command),
  },
  dashboard: {
    getSnapshot: () => ipcRenderer.invoke("docnest:dashboard:get"),
    perform: (command) => ipcRenderer.invoke("docnest:dashboard:perform", command),
  },
  projectDetails: {
    getSnapshot: (projectKey) => ipcRenderer.invoke(
      "docnest:project-details:get",
      projectKey,
    ),
    perform: (projectKey, command) => ipcRenderer.invoke(
      "docnest:project-details:perform",
      projectKey,
      command,
    ),
  },
});
