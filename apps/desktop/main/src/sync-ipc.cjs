/*
 * Purpose: Validates sync renderer requests and returns sanitized snapshots through the desktop IPC boundary.
 * Used by:
 *   - apps/desktop/main/src/main.cjs
 *   - apps/desktop/preload/src/preload.cjs
 *   - tests/integration/desktop-sync-ipc.test.cjs
 *   - tests/integration/r05-sync-status.test.cjs
 *   - tests/integration/rel02-failure-classification.test.cjs
 *   - tests/integration/rel03-recovery.test.cjs
 */
"use strict";

const { ipcMain } = require("electron");
const {
  SYNC_IPC_CHANNELS,
  validateSyncCommand,
} = require("../../../../packages/shared-contracts/src/desktop-sync.cjs");

const { issuesFromResult, issueFromError } = require("../../../../packages/shared-contracts/src/sync-issues.cjs");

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
      maintenance: state.maintenance ?? null,
      latestRun: state.latestResult === null ? null : mapLatestRun(state.latestResult),
    };
  }

  function rejection(error) {
    const { scope: _scope, ...issue } = issueFromError(error);
    return { rejection: issue };
  }

  ipcMain.handle(
    SYNC_IPC_CHANNELS.get,
    (_event, projectKey) => getSnapshot(projectKey),
  );
  ipcMain.handle(SYNC_IPC_CHANNELS.perform, async (_event, input) => {
    let command;
    try { command = validateSyncCommand(input); }
    catch { return rejection({ code: "INVALID_SYNC_REQUEST" }); }
    let before;
    try { before = syncCoordinator.getProjectState(command.projectKey).latestResult; }
    catch (error) { return rejection(error); }
    try {
      if (command.type === "cancelProject") syncCoordinator.cancelProject(command.projectKey);
      else if (command.type === "retryProject") await syncCoordinator.retryProject(command.projectKey);
      else if (command.type === "requestSync") await syncCoordinator.requestSync(command.projectKey);
      else await syncCoordinator.runProject({ projectKey: command.projectKey, mode: command.mode });
      return getSnapshot(command.projectKey);
    } catch (error) {
      // An executed run (including a failed history write) has its own authoritative result.
      // Pre-execution rejection is operational feedback and never a replacement run.
      let after;
      try { after = syncCoordinator.getProjectState(command.projectKey).latestResult; }
      catch { return rejection(error); }
      if (after && after !== before) return getSnapshot(command.projectKey);
      return rejection(error);
    }
  });
}

module.exports = {
  registerSyncIpc,
};
