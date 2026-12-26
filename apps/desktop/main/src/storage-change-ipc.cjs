/*
 * Purpose: Validates storage change renderer requests and returns sanitized snapshots through the desktop IPC boundary.
 * Used by:
 *   - apps/desktop/main/src/main.cjs
 *   - apps/desktop/preload/src/preload.cjs
 *   - tests/integration/desktop-storage-change.test.cjs
 */
"use strict";
const { STORAGE_CHANGE_IPC_CHANNELS, validateStorageChangeCommand } = require("../../../../packages/shared-contracts/src/desktop-storage-change.cjs");
function registerStorageChangeIpc({ service }) {
  const { ipcMain } = require("electron");
  ipcMain.handle(STORAGE_CHANGE_IPC_CHANNELS.get, () => service.getSnapshot());
  ipcMain.handle(STORAGE_CHANGE_IPC_CHANNELS.perform, (_event, input) => service.perform(validateStorageChangeCommand(input)));
}
module.exports = { registerStorageChangeIpc };
