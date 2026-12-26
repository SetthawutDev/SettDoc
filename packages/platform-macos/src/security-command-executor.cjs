/*
 * Purpose: Executes bounded Keychain commands without shell interpolation or returning secrets through application APIs.
 * Used by:
 *   - apps/desktop/main/src/add-project-ipc.cjs
 *   - apps/desktop/main/src/main.cjs
 *   - apps/desktop/main/src/settings-ipc.cjs
 *   - apps/desktop/main/src/sync-runtime.cjs
 *   - packages/platform-macos/src/macos-keychain-credential-store.cjs
 *   - tests/engine/macos-keychain-credential-store.test.cjs
 */
const { execFile } = require("node:child_process");

const SECURITY_EXECUTABLE = "/usr/bin/security";
const MAX_SECURITY_OUTPUT_BYTES = 64 * 1024;

// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function validateRequest(request) {
  if (!request || typeof request !== "object" || Array.isArray(request)
    || request.executable !== SECURITY_EXECUTABLE
    || !Array.isArray(request.args)
    || request.args.some((argument) => typeof argument !== "string")
    || request.shell !== false) {
    throw new TypeError("A direct, non-shell macOS security request is required.");
  }
}

function createSecurityCommandExecutor() {
  return Object.freeze({
    execute(request) {
      validateRequest(request);
      return new Promise((resolve, reject) => {
        execFile(request.executable, request.args, {
          encoding: "utf8",
          maxBuffer: MAX_SECURITY_OUTPUT_BYTES,
          shell: false,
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
          reject(error);
        });
      });
    },
  });
}

module.exports = {
  MAX_SECURITY_OUTPUT_BYTES,
  SECURITY_EXECUTABLE,
  createSecurityCommandExecutor,
};
