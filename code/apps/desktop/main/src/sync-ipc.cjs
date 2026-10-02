"use strict";

const { app, ipcMain } = require("electron");
const {
  SYNC_IPC_CHANNELS,
  validateSyncCommand,
} = require("../../../../packages/shared-contracts/src/desktop-sync.cjs");
const { createSyncRuntime } = require("./sync-runtime.cjs");

let registered = false;

function validateProjectKey(projectKey) {
  if (typeof projectKey !== "string" || projectKey.length === 0) {
    throw new TypeError("projectKey must be a non-empty string.");
  }
  return projectKey;
}

function summaryCount(summary, field) {
  const value = summary?.[field];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function mapOutcome(outcome) {
  switch (outcome) {
    case "success":
      return "success";
    case "partial_success":
      return "partialSuccess";
    case "failed":
    case "canceled":
    default:
      return "failed";
  }
}

function mapLatestRun(result) {
  const outcome = mapOutcome(result?.outcome);
  const committed = summaryCount(result?.summary, "committed");
  const relocated = summaryCount(result?.summary, "relocated");
  const unchanged = summaryCount(result?.summary, "unchanged");
  const failed = summaryCount(result?.summary, "failed");
  const inaccessible = summaryCount(result?.summary, "inaccessible");
  const conflicted = summaryCount(result?.summary, "conflicted");
  return {
    outcome,
    completedAt: new Date().toISOString(),
    counts: {
      successful: committed + relocated,
      skipped: unchanged,
      failed: failed + inaccessible + conflicted,
    },
    hasConflict: conflicted > 0,
    retryAvailable: outcome !== "success",
  };
}

function failedLatestRun() {
  return {
    outcome: "failed",
    completedAt: new Date().toISOString(),
    counts: {
      successful: 0,
      skipped: 0,
      failed: 1,
    },
    hasConflict: false,
    retryAvailable: true,
  };
}

function registerSyncIpc() {
  if (registered) return;
  registered = true;

  const runtime = createSyncRuntime({
    stateDirectory: app.getPath("userData"),
  });
  const activeProjects = new Set();
  const latestRuns = new Map();

  function getSnapshot(inputProjectKey) {
    const projectKey = validateProjectKey(inputProjectKey);
    return {
      projectKey,
      activity: activeProjects.has(projectKey) ? "syncing" : "idle",
      latestRun: latestRuns.get(projectKey) ?? null,
    };
  }

  async function runProject(command) {
    if (activeProjects.has(command.projectKey)) {
      return getSnapshot(command.projectKey);
    }

    activeProjects.add(command.projectKey);
    try {
      const result = await runtime.runProject({
        projectKey: command.projectKey,
        mode: command.mode,
      });
      latestRuns.set(command.projectKey, mapLatestRun(result));
    } catch {
      latestRuns.set(command.projectKey, failedLatestRun());
    } finally {
      activeProjects.delete(command.projectKey);
    }
    return getSnapshot(command.projectKey);
  }

  ipcMain.handle(
    SYNC_IPC_CHANNELS.get,
    (_event, projectKey) => getSnapshot(projectKey),
  );
  ipcMain.handle(SYNC_IPC_CHANNELS.perform, async (_event, input) => {
    const command = validateSyncCommand(input);
    return runProject(command);
  });
}

module.exports = {
  registerSyncIpc,
};
