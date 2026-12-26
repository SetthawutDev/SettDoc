/*
 * Purpose: Defines the validated project details commands and snapshots shared across privileged IPC boundaries.
 * Used by:
 *   - apps/desktop/main/src/project-details-ipc.cjs
 *   - tests/integration/desktop-project-removal.test.cjs
 */
"use strict";

const path = require("node:path");

const PROJECT_DETAILS_IPC_CHANNELS = Object.freeze({
  get: "docnest:project-details:get",
  perform: "docnest:project-details:perform",
});

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasExactKeys(value, expectedKeys) {
  const keys = Object.keys(value);
  return keys.length === expectedKeys.length
    && keys.every((key) => expectedKeys.includes(key));
}

// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function validateProjectDetailsCommand(command) {
  if (!isRecord(command) || typeof command.type !== "string") {
    throw new TypeError("Project Details command must be a supported command object.");
  }

  switch (command.type) {
    case "revealProjectFile": {
      const key = command.nodeKey;
      if (!hasExactKeys(command, ["type", "nodeKey"])
        || typeof key !== "string" || key.trim().length === 0
        || key.includes("\0") || key.includes("\\")
        || path.posix.isAbsolute(key) || path.win32.isAbsolute(key)
        || key.split("/").some((part) => part === ".." || part === ".docnest")) {
        throw new TypeError("revealProjectFile requires a safe relative nodeKey.");
      }
      return command;
    }
    case "setProjectPause":
      if (!hasExactKeys(command, ["type", "paused"])
        || typeof command.paused !== "boolean") {
        throw new TypeError("setProjectPause requires exactly a boolean paused value.");
      }
      return command;
    case "copyProjectPath":
    case "openProjectFolder":
    case "removeProjectKeepLocal":
    case "removeProjectDeleteManaged":
      if (!hasExactKeys(command, ["type"])) {
        throw new TypeError(`${command.type} does not accept additional fields.`);
      }
      return command;
    default:
      throw new TypeError("Project Details command type is not supported.");
  }
}

module.exports = {
  PROJECT_DETAILS_IPC_CHANNELS,
  validateProjectDetailsCommand,
};
