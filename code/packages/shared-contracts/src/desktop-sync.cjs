"use strict";

const SYNC_IPC_CHANNELS = Object.freeze({
  get: "docnest:sync:get",
  perform: "docnest:sync:perform",
});
const SYNC_MODES = new Set(["incremental", "refresh_hierarchy", "full"]);

function hasExactKeys(value, expectedKeys) {
  const keys = Reflect.ownKeys(value);
  return keys.length === expectedKeys.length
    && expectedKeys.every((key) => Object.hasOwn(value, key));
}

function validateSyncCommand(command) {
  if (command === null || typeof command !== "object" || Array.isArray(command)
    || typeof command.projectKey !== "string"
    || command.projectKey.length === 0) {
    throw new TypeError("Invalid sync command.");
  }
  const valid = command.type === "runProject"
    ? hasExactKeys(command, ["type", "projectKey", "mode"]) && SYNC_MODES.has(command.mode)
    : (command.type === "requestSync" || command.type === "cancelProject" || command.type === "retryProject")
      && hasExactKeys(command, ["type", "projectKey"]);
  if (!valid) {
    throw new TypeError("Invalid sync command.");
  }
  return command;
}

module.exports = {
  SYNC_IPC_CHANNELS,
  validateSyncCommand,
};
