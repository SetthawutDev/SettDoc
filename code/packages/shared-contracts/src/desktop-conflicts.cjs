"use strict";

const CONFLICT_IPC_CHANNELS = Object.freeze({
  get: "docnest:conflicts:get",
  perform: "docnest:conflicts:perform",
});

function validateConflictProjectKey(value) {
  if (typeof value !== "string" || !value || value.length > 512 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new TypeError("A registered project key is required.");
  }
  return value;
}

function validateConflictCommand(command) {
  if (!command || typeof command !== "object" || Array.isArray(command)
    || Object.keys(command).length !== 3
    || !Object.keys(command).every((key) => ["projectKey", "descriptor", "action"].includes(key))
    || !["keep_local", "replace_latest", "later"].includes(command.action)
    || typeof command.descriptor !== "string"
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(command.descriptor)) {
    throw new TypeError("A supported conflict command is required.");
  }
  validateConflictProjectKey(command.projectKey);
  return { projectKey: command.projectKey, descriptor: command.descriptor, action: command.action };
}

module.exports = { CONFLICT_IPC_CHANNELS, validateConflictCommand, validateConflictProjectKey };
