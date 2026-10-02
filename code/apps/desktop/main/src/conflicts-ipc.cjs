"use strict";
const { ipcMain } = require("electron");
const { CONFLICT_IPC_CHANNELS, validateConflictCommand, validateConflictProjectKey } = require("../../../../packages/shared-contracts/src/desktop-conflicts.cjs");
let registered = false;
function registerConflictsIpc({ runtime }) {
  if (registered) return;
  registered = true;
  ipcMain.handle(CONFLICT_IPC_CHANNELS.get, async (_event, projectKey) => {
    validateConflictProjectKey(projectKey);
    try { return { status: "ready", conflict: await runtime.getConflictSnapshot(projectKey) }; }
    catch { return { status: "unavailable", conflict: null }; }
  });
  ipcMain.handle(CONFLICT_IPC_CHANNELS.perform, async (_event, input) => {
    const command = validateConflictCommand(input);
    try { return await runtime.resolveConflict(command); }
    catch { return { status: "unavailable" }; }
  });
}
module.exports = { registerConflictsIpc };
