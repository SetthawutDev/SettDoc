"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("docnest", {
  conflicts: {
    getSnapshot: (projectKey) => ipcRenderer.invoke("docnest:conflicts:get", projectKey),
    perform: (command) => ipcRenderer.invoke("docnest:conflicts:perform", command),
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
