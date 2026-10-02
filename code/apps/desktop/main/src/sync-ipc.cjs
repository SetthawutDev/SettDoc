"use strict";

const { ipcMain } = require("electron");
const {
  SYNC_IPC_CHANNELS,
  validateSyncCommand,
} = require("../../../../packages/shared-contracts/src/desktop-sync.cjs");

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
    completedAt: result.completedAt,
    startedAt: result.startedAt,
    mode: result.mode,
    counts: {
      successful: committed + relocated,
      skipped: unchanged,
      failed: failed + inaccessible + conflicted,
    },
    hasConflict: conflicted > 0,
    retryAvailable: outcome !== "success",
  };
}

function registerSyncIpc({ syncCoordinator }) {
  if (registered) return;
  registered = true;

  function getSnapshot(inputProjectKey) {
    const projectKey = validateProjectKey(inputProjectKey);
    const state = syncCoordinator.getProjectState(projectKey);
    return {
      projectKey,
      activity: state.activity,
      activeMode: state.activeMode,
      startedAt: state.startedAt,
      progress: state.progress,
      latestRun: state.latestResult === null ? null : mapLatestRun(state.latestResult),
    };
  }

  async function runProject(command) {
    try {
      await syncCoordinator.runProject({ projectKey: command.projectKey, mode: command.mode });
    } catch {
      // The coordinator retains the failed result for the existing snapshot contract.
    }
    return getSnapshot(command.projectKey);
  }

  ipcMain.handle(
    SYNC_IPC_CHANNELS.get,
    (_event, projectKey) => getSnapshot(projectKey),
  );
  ipcMain.handle(SYNC_IPC_CHANNELS.perform, async (_event, input) => {
    const command = validateSyncCommand(input);
    if (command.type === "cancelProject") {
      syncCoordinator.cancelProject(command.projectKey);
      return getSnapshot(command.projectKey);
    }
    if (command.type === "retryProject") {
      try {
        await syncCoordinator.retryProject(command.projectKey);
      } catch {
        // Return the same safe snapshot behavior used for a failed manual sync.
      }
      return getSnapshot(command.projectKey);
    }
    return runProject(command);
  });
}

module.exports = {
  registerSyncIpc,
};
