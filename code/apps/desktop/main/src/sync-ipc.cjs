"use strict";

const { ipcMain } = require("electron");
const {
  SYNC_IPC_CHANNELS,
  validateSyncCommand,
} = require("../../../../packages/shared-contracts/src/desktop-sync.cjs");

const { issuesFromResult } = require("../../../../packages/shared-contracts/src/sync-issues.cjs");

let registered = false;

function validateProjectKey(projectKey) {
  if (typeof projectKey !== "string" || projectKey.length === 0) {
    throw new TypeError("projectKey must be a non-empty string.");
  }
  return projectKey;
}

function summaryCount(summary, field) {
  const value = summary?.[field];
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function mapOutcome(outcome) {
  switch (outcome) {
    case "success":
      return "success";
    case "partial_success":
      return "partialSuccess";
    case "failed":
      return "failed";
    case "canceled":
      return "canceled";
    default:
      return "failed";
  }
}

function mapLatestRun(result) {
  let outcome = mapOutcome(result?.outcome);
  const committed = summaryCount(result?.summary, "committed");
  const relocated = summaryCount(result?.summary, "relocated");
  const unchanged = summaryCount(result?.summary, "unchanged");
  const failed = summaryCount(result?.summary, "failed");
  const inaccessible = summaryCount(result?.summary, "inaccessible");
  const conflicted = summaryCount(result?.summary, "conflicted");
  if (outcome === "success" && failed + inaccessible + conflicted > 0) outcome = "partialSuccess";
  const issues = issuesFromResult(result);
  const issueCount = outcome === "success" || outcome === "canceled" ? 0 : Math.max(1, failed + inaccessible + conflicted, issues.length);
  return {
    outcome,
    issues: issueCount > 0 && issues.length === 0 ? [{ kind: "unknown" }] : issues,
    issueCount,
    completedAt: result.completedAt,
    startedAt: result.startedAt,
    mode: result.mode,
    counts: {
      successful: committed + relocated,
      skipped: unchanged,
      failed: failed + inaccessible + conflicted,
    },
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
      await (command.type === "requestSync"
        ? syncCoordinator.requestSync(command.projectKey)
        : syncCoordinator.runProject({ projectKey: command.projectKey, mode: command.mode }));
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
