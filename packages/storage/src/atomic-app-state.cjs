/*
 * Purpose: Serializes application-state updates and makes validated replacements durable before reporting completion.
 * Used by:
 *   - packages/storage/src/latest-run-repository.cjs
 *   - packages/storage/src/storage-migration-repository.cjs
 *   - packages/storage/src/sync-diagnostic-repository.cjs
 */
"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const queues = new Map();
// One mutation queue per app-owned file, including separate repository instances.
class AtomicAppState {
  constructor({ stateDirectory, fileName, validate, empty, fileSystem = fs }) {
    this.stateDirectory = path.resolve(stateDirectory);
    this.filePath = path.join(this.stateDirectory, fileName);
    this.validate = validate;
    this.empty = empty;
    this.fs = fileSystem;
  }
  async load() {
    let text;
    try { text = await this.fs.readFile(this.filePath, "utf8"); }
    catch (error) { if (error.code === "ENOENT") return this.empty(); throw error; }
    return this.validate(JSON.parse(text));
  }
  mutate(update) {
    const previous = queues.get(this.filePath) ?? Promise.resolve();
    const current = previous.catch(() => {}).then(async () => {
      const next = this.validate(await update(await this.load()));
      await this.replace(next);
      return next;
    });
    const tail = current.catch(() => {});
    queues.set(this.filePath, tail);
    void tail.then(() => { if (queues.get(this.filePath) === tail) queues.delete(this.filePath); });
    return current;
  }
  // Release the opened resource on both success and failure; inspection errors must not leave a
  // descriptor owned by a later operation.
  async replace(next) {
    this.validate(next);
    await this.fs.mkdir(this.stateDirectory, { recursive: true, mode: 0o700 });
    const temporary = path.join(this.stateDirectory, `.app-state-${randomUUID()}`);
    let handle, owned = false;
    try {
      handle = await this.fs.open(temporary, "wx", 0o600);
      owned = true;
      await handle.writeFile(`${JSON.stringify(next)}\n`, "utf8");
      this.validate(JSON.parse(await this.fs.readFile(temporary, "utf8")));
      await handle.sync();
      await handle.close(); handle = null;
      await this.fs.rename(temporary, this.filePath);
      owned = false;
      // A migration intent must be durable before the first exclusive move.
      const directory = await this.fs.open(this.stateDirectory, "r");
      try { await directory.sync(); } finally { await directory.close(); }
    } finally {
      await handle?.close().catch(() => {});
      if (owned) await this.fs.rm(temporary, { force: true }).catch(() => {});
    }
  }
}
function exact(value, keys) {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || Object.keys(value).length !== keys.length || keys.some((key) => !Object.hasOwn(value, key))) throw new Error("Invalid app state.");
}
function identity(value) {
  if (typeof value !== "string" || !value || value.trim() !== value || /[\u0000-\u001f\u007f]/.test(value)) throw new Error("Invalid identity.");
}
module.exports = { AtomicAppState, exact, identity };
