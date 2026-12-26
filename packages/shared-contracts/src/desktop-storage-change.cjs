/*
 * Purpose: Defines the validated storage change commands and snapshots shared across privileged IPC boundaries.
 * Used by:
 *   - apps/desktop/main/src/storage-change-ipc.cjs
 *   - apps/desktop/main/src/storage-change.cjs
 *   - tests/integration/desktop-storage-change.test.cjs
 */
"use strict";
const STORAGE_CHANGE_IPC_CHANNELS = Object.freeze({ get: "docnest:storage-change:get", perform: "docnest:storage-change:perform" });
function validateStorageChangeCommand(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)
    || Reflect.ownKeys(input).length !== 1 || !Object.hasOwn(input, "type")
    || !["selectCandidate", "moveExistingMirrors", "createFreshMirrors", "cancel"].includes(input.type)) {
    throw new TypeError("Invalid storage change command.");
  }
  return input;
}
module.exports = { STORAGE_CHANGE_IPC_CHANNELS, validateStorageChangeCommand };
