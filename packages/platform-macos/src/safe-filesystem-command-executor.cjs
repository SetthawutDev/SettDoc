/*
 * Purpose: Runs the native helper directly with bounded output and timeout handling, preserving whether it started.
 * Used by:
 *   - apps/desktop/main/src/sync-runtime.cjs
 *   - packages/platform-macos/src/read-only-files.cjs
 *   - packages/platform-macos/src/safe-filesystem.cjs
 *   - tests/engine/project-cleanup.test.cjs
 *   - tests/engine/safe-page-asset-bundle-migration.test.cjs
 *   - tests/engine/safe-remaining-storage-mutations.test.cjs
 *   - tests/engine/safe-single-page-migration.test.cjs
 *   - tests/helpers/migration-crash.cjs
 *   - tests/helpers/native-safe-filesystem-fixture.cjs
 *   - tests/helpers/native-storage.cjs
 *   - tests/helpers/r04b1-restore-demo.cjs
 *   - tests/helpers/r04b2-restore-demo.cjs
 *   - tests/helpers/safe-transaction-metadata-fixture.cjs
 *   - tests/integration/desktop-conflicts.test.cjs
 *   - tests/integration/desktop-project-removal.test.cjs
 *   - tests/integration/desktop-storage-change.test.cjs
 *   - tests/integration/restart-recovery.test.cjs
 */
const { execFile } = require("node:child_process");
const path = require("node:path");

const MAX_SAFE_FILESYSTEM_OUTPUT_BYTES = 16 * 1024;
const SAFE_FILESYSTEM_EXECUTION_TIMEOUT_MS = 30_000;

class SafeFilesystemExecutionError extends Error {
  constructor(helperStarted) {
    super("The native SafeFilesystem helper execution failed.");
    this.name = "SafeFilesystemExecutionError";
    this.helperStarted = helperStarted;
  }
}

// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function requireExecutablePath(value) {
  if (typeof value !== "string"
    || value.length === 0
    || value.trim() !== value
    || /[\u0000-\u001f\u007f]/.test(value)
    || !path.isAbsolute(value)) {
    throw new TypeError("An absolute native SafeFilesystem helper path is required.");
  }
  return value;
}

function createSafeFilesystemCommandExecutor(helperExecutable) {
  const executable = requireExecutablePath(helperExecutable);

  return Object.freeze({
    execute(request) {
      if (!request || typeof request !== "object" || Array.isArray(request)
        || request.executable !== executable
        || !Array.isArray(request.args)
        || request.args.length < 2
        || (request.args.length > 4 && !(request.args.length === 10
          && ["exchange", "publish-exclusive", "move-exclusive"].includes(request.args[0])
          && request.args.slice(4).every((value) => /^(?:\d+|absent)$/.test(value))))
        || request.args.some((argument) => typeof argument !== "string")
        || request.shell !== false
        || request.maxOutputBytes !== MAX_SAFE_FILESYSTEM_OUTPUT_BYTES) {
        throw new TypeError("A bounded, direct native SafeFilesystem request is required.");
      }

      return new Promise((resolve, reject) => {
        let helperStarted = false;
        let child;
        try {
          child = execFile(executable, request.args, {
            encoding: "utf8",
            maxBuffer: MAX_SAFE_FILESYSTEM_OUTPUT_BYTES,
            shell: false,
            timeout: SAFE_FILESYSTEM_EXECUTION_TIMEOUT_MS,
            windowsHide: true,
          }, (error, stdout, stderr) => {
            if (!error) {
              resolve({ exitCode: 0, stdout, stderr });
              return;
            }
            if (Number.isInteger(error.code)) {
              resolve({ exitCode: error.code, stdout: stdout || "", stderr: stderr || "" });
              return;
            }
            reject(new SafeFilesystemExecutionError(helperStarted));
          });
        } catch {
          reject(new SafeFilesystemExecutionError(false));
          return;
        }
        child.once("spawn", () => {
          helperStarted = true;
        });
      });
    },
  });
}

module.exports = {
  MAX_SAFE_FILESYSTEM_OUTPUT_BYTES,
  SAFE_FILESYSTEM_EXECUTION_TIMEOUT_MS,
  SafeFilesystemExecutionError,
  createSafeFilesystemCommandExecutor,
};
