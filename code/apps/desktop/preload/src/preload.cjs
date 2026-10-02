"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("docnest", {
  settings: {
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
