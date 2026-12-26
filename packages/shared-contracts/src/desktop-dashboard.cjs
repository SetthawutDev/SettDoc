/*
 * Purpose: Defines the validated dashboard commands and snapshots shared across privileged IPC boundaries.
 * Used by:
 *   - apps/desktop/main/src/dashboard-ipc.cjs
 */
"use strict";

const DASHBOARD_IPC_CHANNELS = Object.freeze({
  get: "docnest:dashboard:get",
  perform: "docnest:dashboard:perform",
});

function hasExactKeys(value, expectedKeys) {
  const keys = Reflect.ownKeys(value);
  return keys.length === expectedKeys.length
    && expectedKeys.every((key) => Object.hasOwn(value, key));
}

// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function validateDashboardCommand(command) {
  if (command === null || typeof command !== "object" || Array.isArray(command)) {
    throw new TypeError("Invalid dashboard command.");
  }

  switch (command.type) {
    case "setProjectPause":
      if (hasExactKeys(command, ["type", "projectKey", "paused"])
        && typeof command.projectKey === "string"
        && typeof command.paused === "boolean") {
        return command;
      }
      break;
    case "copyProjectPath":
    case "openProjectFolder":
      if (hasExactKeys(command, ["type", "projectKey"])
        && typeof command.projectKey === "string") {
        return command;
      }
      break;
    default:
      break;
  }

  throw new TypeError("Invalid dashboard command.");
}

module.exports = {
  DASHBOARD_IPC_CHANNELS,
  validateDashboardCommand,
};
