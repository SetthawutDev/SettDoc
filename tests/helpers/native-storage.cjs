"use strict";

const { before, after } = require("node:test");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { MacOSSafeFilesystem } = require("../../code/packages/platform-macos/src/safe-filesystem.cjs");
const { createSafeFilesystemCommandExecutor } = require("../../code/packages/platform-macos/src/safe-filesystem-command-executor.cjs");
const { SafePageCommitter } = require("../../code/packages/storage/src/safe-page-commit.cjs");
const { SyncProjectStorage } = require("../../code/packages/storage/src/sync-project-storage.cjs");

// Each test process owns a temporary production helper. No legacy unsafe fallback.
let buildDirectory;
let helperExecutable;
before(async () => {
  buildDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-system-native-"));
  helperExecutable = path.join(buildDirectory, "safe-filesystem");
  await promisify(execFile)("/usr/bin/xcrun", [
    "clang", "-std=c11", "-Wall", "-Wextra", "-Werror", "-Wpedantic",
    "-Wconversion", "-Wshadow", "-Wformat=2", "-Wstrict-prototypes",
    "-Wmissing-prototypes",
    path.resolve(__dirname, "../../code/packages/platform-macos/native/docnest-safe-filesystem.c"),
    "-o", helperExecutable,
  ], { shell: false, encoding: "utf8", maxBuffer: 16 * 1024 });
});
after(async () => {
  if (buildDirectory) await fs.rm(buildDirectory, { recursive: true, force: true });
});

function nativeFilesystem(rootPath) {
  return new MacOSSafeFilesystem({ rootPath, helperExecutable,
    executor: createSafeFilesystemCommandExecutor(helperExecutable) });
}
function createCommitter(options = {}) {
  return new SafePageCommitter({ safeFilesystemFactory: nativeFilesystem, ...options });
}
function createStorage(options = {}) {
  return new SyncProjectStorage({ committer: createCommitter(), ...options });
}
module.exports = { nativeFilesystem, createCommitter, createStorage };
