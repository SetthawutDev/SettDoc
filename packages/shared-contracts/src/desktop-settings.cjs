/*
 * Purpose: Defines the validated settings commands and snapshots shared across privileged IPC boundaries.
 * Used by:
 *   - apps/desktop/main/src/settings-ipc.cjs
 */
"use strict";

const SETTINGS_IPC_CHANNELS = Object.freeze({
  get: "docnest:settings:get",
  updatesChanged: "docnest:settings:updates-changed",
  perform: "docnest:settings:perform",
});

function hasExactKeys(value, expectedKeys) {
  const keys = Reflect.ownKeys(value);
  return keys.length === expectedKeys.length
    && expectedKeys.every((key) => Object.hasOwn(value, key));
}

// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function validateSettingsCommand(command) {
  if (command === null || typeof command !== "object" || Array.isArray(command)) {
    throw new TypeError("Invalid settings command.");
  }

  switch (command.type) {
    case "validateNotionToken":
      if (hasExactKeys(command, ["type", "token"])
        && typeof command.token === "string"
        && command.token.length > 0
        && !command.token.includes("\0")) {
        return command;
      }
      break;
    case "setStartAtLogin":
      if (hasExactKeys(command, ["type", "enabled"])
        && typeof command.enabled === "boolean") {
        return command;
      }
      break;
    case "setGlobalPause":
      if (hasExactKeys(command, ["type", "paused"])
        && typeof command.paused === "boolean") {
        return command;
      }
      break;
    case "checkForUpdates":
    case "downloadUpdate":
    case "openReleaseNotes":
    case "chooseMainFolder":
    case "copyMainFolderPath":
      if (hasExactKeys(command, ["type"])) return command;
      break;
    default:
      break;
  }

  throw new TypeError("Invalid settings command.");
}

module.exports = {
  SETTINGS_IPC_CHANNELS,
  validateSettingsCommand,
};
