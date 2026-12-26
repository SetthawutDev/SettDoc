/*
 * Purpose: Owns project/run exclusion and stale-lock handling, keeping one writer responsible for recovery.
 * Used by:
 *   - packages/storage/src/safe-page-commit.cjs
 */
"use strict";
const {
  withJournalReadCache,
  fs,
  LOCK_FILE,
  RUN_LOCK_FILE,
  SafePageCommitError,
} = require("./shared.cjs");

module.exports = {
// Writer ownership must remain exclusive until cleanup finishes; stale-state recovery must not
// displace a live writer.
async withSyncRunLock(storageRoot, operation) {
    if (typeof operation !== "function") throw new TypeError("A sync run operation is required.");
    const root = await this.requireStorageRoot(storageRoot);
    await this.ensureStateDirectory(root);
    const lockPath = this.statePath(root, RUN_LOCK_FILE);
    await this.acquireLock(lockPath);
    try {
      return await withJournalReadCache(root, () => operation(root));
    } finally {
      await this.fs.rm(lockPath, { force: true });
    }
  },

// Writer ownership must remain exclusive until cleanup finishes; stale-state recovery must not
// displace a live writer.
async withProjectLock(root, operation) {
    await this.ensureStateDirectory(root);
    const lockPath = this.statePath(root, LOCK_FILE);
    await this.acquireLock(lockPath);
    try {
      return await operation();
    } finally {
      await this.fs.rm(lockPath, { force: true });
    }
  },

// Release the opened resource on both success and failure; inspection errors must not leave a
// descriptor owned by a later operation.
async acquireLock(lockPath) {
    const acquire = async (mayRecoverStale) => {
      try {
        const handle = await this.fs.open(lockPath, "wx", 0o600);
        try {
          await handle.writeFile(JSON.stringify({ pid: process.pid }), "utf8");
        } finally {
          await handle.close();
        }
      } catch (error) {
        if (error?.code !== "EEXIST") throw error;
        if (mayRecoverStale && await this.removeStaleLock(lockPath)) return acquire(false);
        throw new SafePageCommitError("ACTIVE_WRITER", "Another writer may be active for this storage root.");
      }
    };
    await acquire(true);
  },

// Writer ownership must remain exclusive until cleanup finishes; stale-state recovery must not
// displace a live writer.
async removeStaleLock(lockPath) {
    let lock;
    try {
      lock = JSON.parse(await this.fs.readFile(lockPath, "utf8"));
    } catch {
      return false;
    }
    if (!Number.isInteger(lock.pid) || lock.pid <= 0) return false;
    try {
      process.kill(lock.pid, 0);
      return false;
    } catch (error) {
      if (error?.code !== "ESRCH") return false;
    }
    await this.fs.rm(lockPath, { force: true });
    return true;
  }
};
