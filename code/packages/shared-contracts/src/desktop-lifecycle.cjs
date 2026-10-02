"use strict";
// I27's approved minimal UI-10 lifecycle boundary. Null means no explicit Quit is pending.
const LIFECYCLE_IPC_CHANNELS = Object.freeze({
  get: "docnest:lifecycle:get", perform: "docnest:lifecycle:perform", changed: "docnest:lifecycle:changed",
});
function validateLifecycleCommand(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)
    || Object.keys(input).length !== 1 || !Object.hasOwn(input, "type")
    || !["quitAndStopSyncing", "continueInBackground", "retryContinueInBackground", "cancel"].includes(input.type)) {
    throw new TypeError("Invalid lifecycle command.");
  }
  return input;
}
module.exports = { LIFECYCLE_IPC_CHANNELS, validateLifecycleCommand };
