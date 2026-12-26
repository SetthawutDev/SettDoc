/*
 * Purpose: Provides anchored observations and checked metadata I/O while retaining object identity and durability evidence.
 * Used by:
 *   - packages/storage/src/safe-page-commit.cjs
 */
"use strict";
const {
  fs,
  path,
  STATE_DIRECTORY,
  SafePageCommitError,
  sha256,
  isMissing,
  normalizeRelativePath,
} = require("./shared.cjs");

module.exports = {
// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
async requireStorageRoot(storageRoot) {
    if (typeof storageRoot !== "string" || storageRoot.length === 0) {
      throw new SafePageCommitError("STORAGE_UNAVAILABLE", "The configured storage root is unavailable.");
    }
    try {
      const resolved = await this.fs.realpath(storageRoot);
      const status = await this.fs.stat(resolved);
      if (!status.isDirectory()) throw new Error("not a directory");
      return resolved;
    } catch (error) {
      throw new SafePageCommitError(
        "STORAGE_UNAVAILABLE",
        "The configured storage root is unavailable.",
        { cause: error },
      );
    }
  },

statePath(root, name) {
    return path.join(root, STATE_DIRECTORY, name);
  },

resolveTarget(root, relativePath) {
    const normalized = normalizeRelativePath(relativePath);
    const resolved = path.resolve(root, normalized);
    if (resolved === root || !resolved.startsWith(`${root}${path.sep}`)) {
      throw new SafePageCommitError("UNSAFE_PATH", "The target path escapes the configured storage root.");
    }
    return resolved;
  },

// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
async assertSafeExistingPath(root, relativePath) {
    const normalized = normalizeRelativePath(relativePath);
    const segments = normalized.split(path.sep);
    let current = root;
    for (const segment of segments.slice(0, -1)) {
      current = path.join(current, segment);
      try {
        const status = await this.fs.lstat(current);
        if (status.isSymbolicLink() || !status.isDirectory()) {
          throw new SafePageCommitError("UNSAFE_PATH", "A storage path component is not a real directory.");
        }
      } catch (error) {
        if (isMissing(error)) return;
        throw error;
      }
    }
    const target = this.resolveTarget(root, normalized);
    try {
      const status = await this.fs.lstat(target);
      if (status.isSymbolicLink() || !status.isFile()) {
        throw new SafePageCommitError("UNSAFE_PATH", "The managed target is not a regular file.");
      }
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
  },

async ensureDirectory(root, relativeDirectory, options = {}) {
    const normalized = relativeDirectory === "."
      ? ""
      : normalizeRelativePath(relativeDirectory, options);
    let current = root;
    for (const segment of normalized ? normalized.split(path.sep) : []) {
      current = path.join(current, segment);
      try {
        const status = await this.fs.lstat(current);
        if (status.isSymbolicLink() || !status.isDirectory()) {
          throw new SafePageCommitError("UNSAFE_PATH", "A storage path component is not a real directory.");
        }
      } catch (error) {
        if (!isMissing(error)) throw error;
        try {
          await this.fs.mkdir(current, { mode: 0o700 });
        } catch (mkdirError) {
          if (mkdirError?.code !== "EEXIST") throw mkdirError;
        }
        const status = await this.fs.lstat(current);
        if (status.isSymbolicLink() || !status.isDirectory()) {
          throw new SafePageCommitError("UNSAFE_PATH", "A storage path component is not a real directory.");
        }
      }
    }
  },

async ensureStateDirectory(root) {
    await this.ensureDirectory(root, STATE_DIRECTORY, { allowStateDirectory: true });
  },

async readJson(filePath, fallback) {
    try {
      return JSON.parse(await this.fs.readFile(filePath, "utf8"));
    } catch (error) {
      if (isMissing(error)) return fallback;
      if (error instanceof SyntaxError) {
        throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored recovery metadata is invalid.");
      }
      throw error;
    }
  },

async atomicJsonWrite(filePath, value) {
    const temporaryPath = `${filePath}.tmp-${this.randomId()}`;
    const serialized = `${JSON.stringify(value, null, 2)}\n`;
    let temporaryOwned = false;
    try {
      await this.writeExclusiveFile(temporaryPath, serialized);
      temporaryOwned = true;
      const verified = JSON.parse(await this.fs.readFile(temporaryPath, "utf8"));
      if (JSON.stringify(verified) !== JSON.stringify(value)) {
        throw new SafePageCommitError("STAGED_WRITE_INVALID", "Staged metadata validation failed.");
      }
      await this.fs.rename(temporaryPath, filePath);
      temporaryOwned = false;
    } finally {
      if (temporaryOwned) await this.fs.rm(temporaryPath, { force: true }).catch(() => {});
    }
  },

async writeExclusiveFile(filePath, content) {
    let handle;
    try {
      handle = await this.fs.open(filePath, "wx", 0o600);
      await handle.writeFile(content, "utf8");
      await handle.sync();
      await handle.close();
      handle = null;
    } catch (error) {
      if (handle) {
        await handle.close().catch(() => {});
        await this.fs.rm(filePath, { force: true }).catch(() => {});
      }
      throw error;
    }
  },

async hashManagedFile(filePath) {
    try {
      const status = await this.fs.lstat(filePath);
      if (status.isSymbolicLink() || !status.isFile()) {
        throw new SafePageCommitError("UNSAFE_PATH", "The managed target is not a regular file.");
      }
      return sha256(await this.fs.readFile(filePath));
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }
};
