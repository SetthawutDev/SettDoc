/*
 * Purpose: Reads anchored files without following unsafe paths or introducing recovery, compilation, or mutation.
 * Used by:
 *   - apps/cli/src/main.cjs
 *   - packages/storage/src/keyword-search.cjs
 *   - packages/storage/src/page-retrieval.cjs
 *   - packages/storage/src/project-catalog.cjs
 *   - packages/storage/src/read-only-project-storage.cjs
 *   - packages/storage/src/sync-project-storage.cjs
 *   - tests/engine/keyword-search.test.cjs
 *   - tests/engine/page-retrieval.test.cjs
 *   - tests/engine/project-catalog.test.cjs
 *   - tests/engine/read-only-files.test.cjs
 *   - tests/integration/agent-query-cli.test.cjs
 */
"use strict";

const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { MacOSSafeFilesystem, validateSafeFilesystemRelativePath } = require("./safe-filesystem.cjs");
const { createSafeFilesystemCommandExecutor } = require("./safe-filesystem-command-executor.cjs");

const MESSAGES = Object.freeze({
  INVALID_PATH: "A canonical, contained filesystem path is required.",
  ROOT_UNAVAILABLE: "The selected storage directory is unavailable.",
  FILE_NOT_FOUND: "The requested storage file is missing.",
  UNSAFE_PATH: "The storage path is not a safe regular file or directory.",
  READ_FAILED: "The storage file could not be read safely.",
  INSPECTION_UNAVAILABLE: "Native read-only filesystem inspection is unavailable.",
  SNAPSHOT_CHANGED: "Storage changed during inspection. Retry the read.",
  RESOURCE_LIMIT: "The storage file exceeds the read limit.",
});

class ReadOnlyStorageError extends Error {
  constructor(code, retryable = false) {
    super(MESSAGES[code] || "Read-only storage is unavailable.");
    this.name = "ReadOnlyStorageError";
    this.code = code;
    this.retryable = retryable;
  }
}

function fail(code, retryable = false) { throw new ReadOnlyStorageError(code, retryable); }

function absolutePath(value) {
  if (typeof value !== "string" || !path.isAbsolute(value) || value.trim() !== value
    || /[\u0000-\u001f\u007f-\u009f\p{Cs}]/u.test(value)
    || value.split("/").some((part) => part === "." || part === "..")) fail("INVALID_PATH");
  return path.parse(value).root === value ? value : value.replace(/\/+$/, "");
}

function relativePath(value) {
  try { return validateSafeFilesystemRelativePath(value); }
  catch { fail("INVALID_PATH"); }
}

function identity(stats) {
  return Object.freeze({ device: String(stats.dev), inode: String(stats.ino), size: String(stats.size) });
}

function sameObject(a, b) {
  return a?.device === b?.device && a?.inode === b?.inode;
}

function sameFile(a, b) { return sameObject(a, b) && a.size === b.size; }

function sameStat(a, b) {
  return sameFile(identity(a), identity(b)) && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs
    && a.nlink === b.nlink && a.mode === b.mode;
}

// No recovery, compilation, capability mutation, directory creation, or write API.
// Dependencies are injectable for isolated tests; production uses the existing native inspector.
async function createReadOnlyFiles(options) {
  return openRoot(options);
}

// Release the opened resource on both success and failure; inspection errors must not leave a
// descriptor owned by a later operation.
async function openRoot(options, parentCheck) {
  const fileSystem = options.fileSystem || fs;
  const selectedPath = absolutePath(options.rootPath);
  let rootPath, rootIdentity;
  try {
    const selected = await fileSystem.lstat(selectedPath, { bigint: true });
    if (!selected.isDirectory() || selected.isSymbolicLink()) fail("UNSAFE_PATH");
    rootPath = await fileSystem.realpath(selectedPath);
    const canonical = await fileSystem.lstat(rootPath, { bigint: true });
    rootIdentity = identity(canonical);
    if (!canonical.isDirectory() || canonical.isSymbolicLink() || !sameObject(rootIdentity, identity(selected))) {
      fail("SNAPSHOT_CHANGED", true);
    }
  } catch (error) {
    if (error instanceof ReadOnlyStorageError) throw error;
    fail("ROOT_UNAVAILABLE");
  }

  let inspector;
  try {
    if (options.safeFilesystemFactory) {
      inspector = await options.safeFilesystemFactory(rootPath);
    } else {
      const executable = absolutePath(options.helperExecutable);
      const entry = await fileSystem.lstat(executable);
      if (!entry.isFile() || entry.isSymbolicLink()) fail("INSPECTION_UNAVAILABLE");
      await fileSystem.access(executable, constants.X_OK);
      inspector = new MacOSSafeFilesystem({ rootPath, helperExecutable: executable,
        executor: createSafeFilesystemCommandExecutor(executable) });
    }
    if (typeof inspector?.inspectEntry !== "function") fail("INSPECTION_UNAVAILABLE");
  } catch { fail("INSPECTION_UNAVAILABLE"); }

  // Reject incomplete or inconsistent input at this boundary, before later operations can mistake
  // it for trusted evidence.
  async function assertCurrent() {
    try {
      await parentCheck?.();
      const current = await fileSystem.lstat(selectedPath, { bigint: true });
      if (!current.isDirectory() || current.isSymbolicLink() || !sameObject(identity(current), rootIdentity)
        || await fileSystem.realpath(selectedPath) !== rootPath) fail("SNAPSHOT_CHANGED", true);
    } catch (error) {
      if (error instanceof ReadOnlyStorageError) throw error;
      fail("SNAPSHOT_CHANGED", true);
    }
  }

  async function inspect(relative) {
    await assertCurrent();
    try { return await inspector.inspectEntry(relative); }
    catch (error) {
      if (["PATH_UNSAFE", "INVALID_ARGUMENT"].includes(error.code)) fail("UNSAFE_PATH");
      if (error.code === "IDENTITY_CHANGED") fail("SNAPSHOT_CHANGED", true);
      fail("INSPECTION_UNAVAILABLE");
    }
  }

  // Release the opened resource on both success and failure; inspection errors must not leave a
  // descriptor owned by a later operation.
  async function observe(relative, maxBytes) {
    relative = relativePath(relative);
    if (maxBytes !== undefined && (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 64 * 1024 * 1024)) {
      throw new TypeError("A read limit between 1 byte and 64 MiB is required.");
    }
    const before = await inspect(relative);
    if (!before.exists) { await assertCurrent(); fail("FILE_NOT_FOUND", true); }
    if (before.type !== "file") fail("UNSAFE_PATH");
    let handle;
    try {
      handle = await fileSystem.open(path.join(rootPath, relative), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const start = await handle.stat({ bigint: true });
      if (!start.isFile() || start.nlink !== 1n) fail("UNSAFE_PATH");
      if (!sameFile(identity(start), before)) fail("SNAPSHOT_CHANGED", true);
      await assertCurrent();
      let bytes;
      if (maxBytes !== undefined) {
        if (start.size > BigInt(maxBytes)) fail("RESOURCE_LIMIT");
        const chunks = [];
        let count = 0;
        // Read at most maxBytes + 1, even if a file grows after the initial stat.
        while (count <= maxBytes) {
          const buffer = Buffer.alloc(Math.min(64 * 1024, maxBytes + 1 - count));
          const { bytesRead } = await handle.read(buffer, 0, buffer.length, count);
          if (bytesRead === 0) break;
          count += bytesRead;
          if (count > maxBytes) fail("RESOURCE_LIMIT");
          chunks.push(buffer.subarray(0, bytesRead));
        }
        bytes = Buffer.concat(chunks, count);
        if (BigInt(count) !== start.size) fail("SNAPSHOT_CHANGED", true);
      }
      const end = await handle.stat({ bigint: true });
      const after = await inspect(relative);
      const final = await handle.stat({ bigint: true });
      if (!sameStat(start, end) || !sameStat(end, final) || !after.exists || !sameFile(identity(final), after)) {
        fail("SNAPSHOT_CHANGED", true);
      }
      await assertCurrent();
      return Object.freeze({ path: path.join(rootPath, relative), relativePath: relative,
        identity: Object.freeze({ ...identity(end), mtimeNs: String(end.mtimeNs), ctimeNs: String(end.ctimeNs),
          mode: String(end.mode), links: String(end.nlink) }),
        ...(bytes === undefined ? {} : { bytes, sha256: createHash("sha256").update(bytes).digest("hex") }) });
    } catch (error) {
      if (error instanceof ReadOnlyStorageError) throw error;
      if (["ENOENT", "ENOTDIR", "ELOOP"].includes(error.code)) fail("SNAPSHOT_CHANGED", true);
      fail("READ_FAILED");
    } finally {
      if (handle) {
        try { await handle.close(); }
        catch { fail("READ_FAILED"); }
      }
    }
  }

  async function directory(relative) {
    relative = relativePath(relative);
    const before = await inspect(relative);
    if (!before.exists) fail("ROOT_UNAVAILABLE");
    if (before.type !== "directory") fail("UNSAFE_PATH");
    const check = async () => {
      const current = await inspect(relative);
      if (!current.exists || current.type !== "directory" || !sameObject(current, before)) fail("SNAPSHOT_CHANGED", true);
    };
    const childPath = path.join(rootPath, relative);
    const child = await openRoot({ ...options, rootPath: childPath }, check);
    if (child.rootPath !== childPath || !sameObject(child.rootIdentity, before)) fail("SNAPSHOT_CHANGED", true);
    await child.assertCurrent();
    return child;
  }

  await assertCurrent();
  return Object.freeze({ rootPath, rootIdentity, assertCurrent, directory,
    inspectFile: (relative) => observe(relative),
    readFile: (relative, { maxBytes } = {}) => {
      if (maxBytes === undefined) throw new TypeError("A bounded read is required.");
      return observe(relative, maxBytes);
    } });
}

module.exports = { createReadOnlyFiles, ReadOnlyStorageError };
