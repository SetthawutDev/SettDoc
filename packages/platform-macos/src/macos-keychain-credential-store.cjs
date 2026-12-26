/*
 * Purpose: Stores and retrieves the Notion credential through the macOS Keychain boundary.
 * Used by:
 *   - apps/desktop/main/src/add-project-ipc.cjs
 *   - apps/desktop/main/src/main.cjs
 *   - apps/desktop/main/src/settings-ipc.cjs
 *   - apps/desktop/main/src/sync-runtime.cjs
 *   - tests/engine/macos-keychain-credential-store.test.cjs
 *   - tests/integration/desktop-add-project.test.cjs
 *   - tests/integration/desktop-qa-launch.test.cjs
 */
const {
  CREDENTIAL_ERROR_CODES,
  CredentialStoreError,
  assertNotionCredentialStore,
  validateNotionToken,
} = require("./notion-credential-store.cjs");
const {
  MAX_SECURITY_OUTPUT_BYTES,
  SECURITY_EXECUTABLE,
} = require("./security-command-executor.cjs");

const KEYCHAIN_IDENTITY = Object.freeze({
  service: "DocNest",
  account: "Notion Integration Token",
});
const SECURITY_ITEM_NOT_FOUND_EXIT_CODE = 44;

function operationError(operation) {
  return new CredentialStoreError(
    CREDENTIAL_ERROR_CODES.OPERATION_FAILED,
    "The macOS Keychain operation failed.",
    { operation },
  );
}

function unavailableError(operation) {
  return new CredentialStoreError(
    CREDENTIAL_ERROR_CODES.KEYCHAIN_UNAVAILABLE,
    "The macOS Keychain is unavailable.",
    { operation },
  );
}

function notFoundError() {
  return new CredentialStoreError(
    CREDENTIAL_ERROR_CODES.NOT_FOUND,
    "The Notion integration credential was not found.",
    { operation: "read_token" },
  );
}

function executorFailureIsUnavailable(error) {
  return error?.code === "ENOENT"
    || error?.code === "ENOTDIR"
    || error?.code === "EACCES"
    || error?.code === "ETIMEDOUT";
}

// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function validateExecutorResponse(response, operation) {
  if (!response || typeof response !== "object" || Array.isArray(response)
    || !Number.isInteger(response.exitCode)
    || typeof response.stdout !== "string"
    || typeof response.stderr !== "string"
    || Buffer.byteLength(response.stdout, "utf8") > MAX_SECURITY_OUTPUT_BYTES
    || Buffer.byteLength(response.stderr, "utf8") > MAX_SECURITY_OUTPUT_BYTES) {
    throw operationError(operation);
  }
  return response;
}

function withoutCommandLineEnding(value) {
  if (value.endsWith("\r\n")) return value.slice(0, -2);
  if (value.endsWith("\n")) return value.slice(0, -1);
  return value;
}

class MacOSKeychainCredentialStore {
  constructor(options = {}) {
    if (typeof options.executor?.execute !== "function") {
      throw new TypeError("An injected macOS security command executor is required.");
    }
    const service = options.service ?? KEYCHAIN_IDENTITY.service;
    if (typeof service !== "string" || !service.trim() || service.length > 128 || /[\u0000-\u001f\u007f]/.test(service)) {
      throw new TypeError("A valid Keychain service identity is required.");
    }
    this.service = service;
    this.executor = options.executor;
  }

  async storeToken(token) {
    const credential = validateNotionToken(token);
    const args = [
      "add-generic-password",
      "-U",
      "-s",
      this.service,
      "-a",
      KEYCHAIN_IDENTITY.account,
      "-w",
      credential,
    ];
    const response = await this.execute(args, "store_token", [args.length - 1]);
    if (response.exitCode !== 0) throw operationError("store_token");
  }

  async readToken() {
    const response = await this.execute([
      "find-generic-password",
      "-s",
      this.service,
      "-a",
      KEYCHAIN_IDENTITY.account,
      "-w",
    ], "read_token");
    if (response.exitCode === SECURITY_ITEM_NOT_FOUND_EXIT_CODE) throw notFoundError();
    if (response.exitCode !== 0) throw operationError("read_token");

    const token = withoutCommandLineEnding(response.stdout);
    if (typeof token !== "string" || token.trim().length === 0 || token.includes("\0")) {
      throw operationError("read_token");
    }
    return token;
  }

  async deleteToken() {
    const response = await this.execute([
      "delete-generic-password",
      "-s",
      this.service,
      "-a",
      KEYCHAIN_IDENTITY.account,
    ], "delete_token");
    if (response.exitCode === SECURITY_ITEM_NOT_FOUND_EXIT_CODE) return false;
    if (response.exitCode !== 0) throw operationError("delete_token");
    return true;
  }

  async execute(args, operation, sensitiveArgumentIndexes = []) {
    const request = Object.freeze({
      executable: SECURITY_EXECUTABLE,
      args: Object.freeze([...args]),
      shell: false,
      maxOutputBytes: MAX_SECURITY_OUTPUT_BYTES,
      sensitiveArgumentIndexes: Object.freeze([...sensitiveArgumentIndexes]),
    });
    let response;
    try {
      response = await this.executor.execute(request);
    } catch (error) {
      if (executorFailureIsUnavailable(error)) throw unavailableError(operation);
      throw operationError(operation);
    }
    return validateExecutorResponse(response, operation);
  }
}

assertNotionCredentialStore(MacOSKeychainCredentialStore.prototype);

module.exports = {
  KEYCHAIN_IDENTITY,
  MacOSKeychainCredentialStore,
  SECURITY_ITEM_NOT_FOUND_EXIT_CODE,
};
