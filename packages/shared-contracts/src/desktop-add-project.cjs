/*
 * Purpose: Defines the validated add project commands and snapshots shared across privileged IPC boundaries.
 * Used by:
 *   - apps/desktop/main/src/add-project-ipc.cjs
 *   - tests/integration/desktop-add-project.test.cjs
 */
"use strict";

const ADD_PROJECT_IPC_CHANNELS = Object.freeze({
  get: "docnest:add-project:get",
  perform: "docnest:add-project:perform",
});

function hasExactKeys(value, expectedKeys) {
  const keys = Reflect.ownKeys(value);
  return keys.length === expectedKeys.length
    && expectedKeys.every((key) => Object.hasOwn(value, key));
}

// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function validateAddProjectCommand(command) {
  if (command === null || typeof command !== "object" || Array.isArray(command)) {
    throw new TypeError("Invalid Add Project command.");
  }

  switch (command.type) {
    case "validateRoot":
      if (hasExactKeys(command, ["type", "notionRootUrl"])
        && typeof command.notionRootUrl === "string"
        && command.notionRootUrl.length > 0) {
        return command;
      }
      break;
    case "registerValidatedProject":
      if (hasExactKeys(command, ["type", "notionRootUrl", "firstSync"])
        && typeof command.notionRootUrl === "string" && command.notionRootUrl.length > 0
        && ["syncNow", "syncLater"].includes(command.firstSync)) return command;
      break;
    case "chooseDestination":
      if (hasExactKeys(command, ["type"])) return command;
      break;
    default:
      break;
  }

  throw new TypeError("Invalid Add Project command.");
}

module.exports = {
  ADD_PROJECT_IPC_CHANNELS,
  validateAddProjectCommand,
};
