/*
 * Purpose: Validates legacy conflict commands without expanding the live UI contract.
 * Used by:
 *   - apps/desktop/main/src/sync-runtime.cjs
 *   - tests/integration/desktop-conflicts.test.cjs
 */
"use strict";

// Internal validation retained only for explicitly selected legacy runtime fixtures.
// V2 exposes no interactive conflict IPC. Historical storage metadata is unchanged.
function validateConflictProjectKey(value) {
  if (typeof value !== "string" || !value || value.length > 512 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new TypeError("A registered project key is required.");
  }
  return value;
}

// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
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

module.exports = { validateConflictCommand, validateConflictProjectKey };
