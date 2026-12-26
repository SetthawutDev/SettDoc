/*
 * Purpose: Defines credential-store validation and safe error handling shared by platform implementations.
 * Used by:
 *   - packages/platform-macos/src/macos-keychain-credential-store.cjs
 *   - tests/engine/macos-keychain-credential-store.test.cjs
 */
const CREDENTIAL_ERROR_CODES = Object.freeze({
  NOT_FOUND: "CREDENTIAL_NOT_FOUND",
  INVALID_INPUT: "INVALID_CREDENTIAL_INPUT",
  KEYCHAIN_UNAVAILABLE: "KEYCHAIN_UNAVAILABLE",
  OPERATION_FAILED: "KEYCHAIN_OPERATION_FAILED",
});

class CredentialStoreError extends Error {
  constructor(code, message, options = {}) {
    super(message);
    this.name = "CredentialStoreError";
    this.code = code;
    if (options.operation) this.operation = options.operation;
  }
}

// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function validateNotionToken(token) {
  if (typeof token !== "string" || token.trim().length === 0 || token.includes("\0")) {
    throw new CredentialStoreError(
      CREDENTIAL_ERROR_CODES.INVALID_INPUT,
      "The Notion integration credential must be a non-empty string.",
      { operation: "store_token" },
    );
  }
  return token;
}

function assertNotionCredentialStore(store) {
  if (typeof store?.storeToken !== "function"
    || typeof store?.readToken !== "function"
    || typeof store?.deleteToken !== "function") {
    throw new TypeError("A Notion credential store must expose storeToken(), readToken(), and deleteToken().");
  }
  return store;
}

module.exports = {
  CREDENTIAL_ERROR_CODES,
  CredentialStoreError,
  assertNotionCredentialStore,
  validateNotionToken,
};
