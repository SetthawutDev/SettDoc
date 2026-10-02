"use strict";
const { STORAGE_CHANGE_IPC_CHANNELS, validateStorageChangeCommand } = require("../../../../packages/shared-contracts/src/desktop-storage-change.cjs");
function registerStorageChangeIpc({ service }) {
  const { ipcMain } = require("electron");
  ipcMain.handle(STORAGE_CHANGE_IPC_CHANNELS.get, () => service.getSnapshot());
  ipcMain.handle(STORAGE_CHANGE_IPC_CHANNELS.perform, (_event, input) => service.perform(validateStorageChangeCommand(input)));
}
module.exports = { registerStorageChangeIpc };
