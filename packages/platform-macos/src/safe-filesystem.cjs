/*
 * Purpose: Validates the native filesystem protocol and exposes checked operations with explicit mutation and durability states.
 * Used by:
 *   - apps/desktop/main/src/sync-runtime.cjs
 *   - packages/platform-macos/src/read-only-files.cjs
 *   - packages/storage/src/internal/managed-mutation/records.cjs
 *   - packages/storage/src/internal/single-page-commit/primitives.cjs
 *   - packages/storage/src/internal/transaction-metadata/records.cjs
 *   - packages/storage/src/read-only-project-storage.cjs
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
 *   - tests/integration/rel03-recovery.test.cjs
 *   - tests/integration/restart-recovery.test.cjs
 */
const path = require("node:path");
const {
  MAX_SAFE_FILESYSTEM_OUTPUT_BYTES,
  SafeFilesystemExecutionError,
} = require("./safe-filesystem-command-executor.cjs");

const NATIVE_PATH_MAX_BYTES = 1024;

const SAFE_FILESYSTEM_ERROR_CODES = Object.freeze({
  NOT_FOUND: "NOT_FOUND",
  DIRECTORY_NOT_EMPTY: "DIRECTORY_NOT_EMPTY",
  ALREADY_EXISTS: "ALREADY_EXISTS",
  IDENTITY_CHANGED: "IDENTITY_CHANGED",
  UNSUPPORTED_FILESYSTEM: "UNSUPPORTED_FILESYSTEM",
  PATH_UNSAFE: "PATH_UNSAFE",
  INVALID_ARGUMENT: "INVALID_ARGUMENT",
  OPERATION_FAILED: "OPERATION_FAILED",
});

const SAFE_FILESYSTEM_MUTATION_STATES = Object.freeze({
  APPLIED: "applied",
  NOT_APPLIED: "not_applied",
  UNKNOWN: "unknown",
});

const SAFE_FILESYSTEM_DURABILITY_STATES = Object.freeze({
  NOT_ATTEMPTED: "not_attempted",
  UNKNOWN: "unknown",
  FAILED: "failed",
});

const CAPABILITY_STATES = new Set(["supported", "unsupported", "unknown"]);
const ERROR_CODE_VALUES = new Set(Object.values(SAFE_FILESYSTEM_ERROR_CODES));
const MUTATION_STATE_VALUES = new Set(Object.values(SAFE_FILESYSTEM_MUTATION_STATES));
const DURABILITY_STATE_VALUES = new Set(Object.values(SAFE_FILESYSTEM_DURABILITY_STATES));
const ENTRY_TYPES = new Set(["file", "directory", "other"]);
const ERROR_RESPONSE_KEYS = new Set([
  "ok",
  "operation",
  "code",
  "systemError",
  "mutationState",
  "durability",
]);
const MUTATION_RESPONSE_KEYS = new Set([
  "ok",
  "operation",
  "atomic",
  "mutationState",
  "durability",
]);
const CAPABILITY_RESPONSE_KEYS = new Set(["ok", "operation", "capabilities"]);
const CAPABILITY_KEYS = new Set([
  "exclusiveRename",
  "atomicSwap",
  "noFollowAny",
  "resolveBeneath",
  "rootAnchored",
]);
const INSPECT_RESPONSE_KEYS = new Set(["ok", "operation", "entry"]);
const ENTRY_KEYS = new Set([
  "exists",
  "type",
  "device",
  "inode",
  "size",
  "evidenceScope",
]);

class SafeFilesystemError extends Error {
  constructor(code, message, options = {}) {
    super(message);
    this.name = "SafeFilesystemError";
    this.code = code;
    if (options.operation) this.operation = options.operation;
    if (Number.isInteger(options.systemError)) this.systemError = options.systemError;
    this.mutationState = options.mutationState || SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED;
    this.durability = options.durability || SAFE_FILESYSTEM_DURABILITY_STATES.NOT_ATTEMPTED;
  }
}

function hasExactKeys(value, keys) {
  return value !== null
    && typeof value === "object"
    && !Array.isArray(value)
    && Object.keys(value).length === keys.size
    && Object.keys(value).every((key) => keys.has(key));
}

// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function requireAbsolutePath(value, description) {
  if (typeof value !== "string"
    || value.length === 0
    || value.trim() !== value
    || /[\u0000-\u001f\u007f]/.test(value)
    || !path.isAbsolute(value)) {
    throw new TypeError(`An absolute ${description} is required.`);
  }
  return value;
}

function isWellFormedUnicode(value) {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index += 1;
    } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      return false;
    }
  }
  return true;
}

function invalidRelativePath(operation) {
  return new SafeFilesystemError(
    SAFE_FILESYSTEM_ERROR_CODES.INVALID_ARGUMENT,
    "The managed filesystem path is not canonical.",
    {
      operation,
      mutationState: SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED,
      durability: SAFE_FILESYSTEM_DURABILITY_STATES.NOT_ATTEMPTED,
    },
  );
}

// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function requireRelativePath(value, operation) {
  if (typeof value !== "string"
    || value.length === 0
    || !isWellFormedUnicode(value)
    || value.normalize("NFC") !== value
    || Buffer.byteLength(value, "utf8") >= NATIVE_PATH_MAX_BYTES
    || value.startsWith("/")
    || value.endsWith("/")
    || value.includes("//")
    || value.includes("\\")
    || /[\u0000-\u001f\u007f]/.test(value)
    || /^[A-Za-z]:\//.test(value)
    || /^[A-Za-z][A-Za-z0-9+.-]*:\//.test(value)
    || path.posix.isAbsolute(value)
    || path.posix.normalize(value) !== value) {
    throw invalidRelativePath(operation);
  }
  const segments = value.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw invalidRelativePath(operation);
  }
  return value;
}

function validateSafeFilesystemRelativePath(value) {
  return requireRelativePath(value, "validate_path");
}

function statePairIsValid(mutationState, durability) {
  if (!MUTATION_STATE_VALUES.has(mutationState) || !DURABILITY_STATE_VALUES.has(durability)) {
    return false;
  }
  if (mutationState === SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED) {
    return durability === SAFE_FILESYSTEM_DURABILITY_STATES.NOT_ATTEMPTED;
  }
  if (mutationState === SAFE_FILESYSTEM_MUTATION_STATES.APPLIED) {
    return durability === SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN
      || durability === SAFE_FILESYSTEM_DURABILITY_STATES.FAILED;
  }
  return durability === SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN;
}

function protocolError(operation, mutationPossible) {
  return new SafeFilesystemError(
    SAFE_FILESYSTEM_ERROR_CODES.OPERATION_FAILED,
    "The native SafeFilesystem response was invalid.",
    {
      operation,
      mutationState: mutationPossible
        ? SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN
        : SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED,
      durability: mutationPossible
        ? SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN
        : SAFE_FILESYSTEM_DURABILITY_STATES.NOT_ATTEMPTED,
    },
  );
}

function parseResponse(response, operation, mutationPossible) {
  if (!response || typeof response !== "object" || Array.isArray(response)
    || !Number.isInteger(response.exitCode)
    || typeof response.stdout !== "string"
    || typeof response.stderr !== "string"
    || Buffer.byteLength(response.stdout, "utf8") > MAX_SAFE_FILESYSTEM_OUTPUT_BYTES
    || Buffer.byteLength(response.stderr, "utf8") > MAX_SAFE_FILESYSTEM_OUTPUT_BYTES
    || response.stderr.length !== 0) {
    throw protocolError(operation, mutationPossible);
  }

  let value;
  try {
    value = JSON.parse(response.stdout);
  } catch {
    throw protocolError(operation, mutationPossible);
  }

  if (value?.ok === false) {
    if (response.exitCode === 0
      || !hasExactKeys(value, ERROR_RESPONSE_KEYS)
      || value.operation !== operation
      || !ERROR_CODE_VALUES.has(value.code)
      || !Number.isInteger(value.systemError)
      || value.systemError < 0
      || !statePairIsValid(value.mutationState, value.durability)) {
      throw protocolError(operation, mutationPossible);
    }
    throw new SafeFilesystemError(
      value.code,
      "The native SafeFilesystem operation failed.",
      {
        operation,
        systemError: value.systemError,
        mutationState: value.mutationState,
        durability: value.durability,
      },
    );
  }
  if (response.exitCode !== 0 || value?.ok !== true || value.operation !== operation) {
    throw protocolError(operation, mutationPossible);
  }
  return value;
}

function validateCapabilities(value, operation) {
  if (!hasExactKeys(value, CAPABILITY_RESPONSE_KEYS)
    || !hasExactKeys(value.capabilities, CAPABILITY_KEYS)
    || Object.values(value.capabilities).some((state) => !CAPABILITY_STATES.has(state))) {
    throw protocolError(operation, false);
  }
  return Object.freeze({ ...value.capabilities });
}

// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function validateInspection(value, operation) {
  if (!hasExactKeys(value, INSPECT_RESPONSE_KEYS)
    || !hasExactKeys(value.entry, ENTRY_KEYS)
    || typeof value.entry.exists !== "boolean"
    || value.entry.evidenceScope !== "live_transaction") {
    throw protocolError(operation, false);
  }

  if (!value.entry.exists) {
    if (value.entry.type !== null
      || value.entry.device !== null
      || value.entry.inode !== null
      || value.entry.size !== null) {
      throw protocolError(operation, false);
    }
  } else if (!ENTRY_TYPES.has(value.entry.type)
    || !/^\d+$/.test(value.entry.device)
    || !/^\d+$/.test(value.entry.inode)
    || !/^\d+$/.test(value.entry.size)) {
    throw protocolError(operation, false);
  }
  return Object.freeze({ ...value.entry });
}

// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function validateMutation(value, operation) {
  if (!hasExactKeys(value, MUTATION_RESPONSE_KEYS)
    || value.atomic !== true
    || value.mutationState !== SAFE_FILESYSTEM_MUTATION_STATES.APPLIED
    || value.durability !== SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN) {
    throw protocolError(operation, true);
  }
  return Object.freeze({
    atomic: true,
    mutationState: value.mutationState,
    durability: value.durability,
  });
}

class MacOSSafeFilesystem {
  constructor(options = {}) {
    this.rootPath = requireAbsolutePath(options.rootPath, "managed filesystem root path");
    this.helperExecutable = requireAbsolutePath(
      options.helperExecutable,
      "native SafeFilesystem helper path",
    );
    if (typeof options.executor?.execute !== "function") {
      throw new TypeError("An injected native SafeFilesystem executor is required.");
    }
    this.executor = options.executor;
  }

  async checkCapabilities() {
    const operation = "capability_check";
    return validateCapabilities(
      await this.execute(operation, ["capability", this.rootPath], false),
      operation,
    );
  }

  async inspectEntry(relativePath) {
    const operation = "inspect";
    return validateInspection(
      await this.execute(
        operation,
        ["inspect", this.rootPath, requireRelativePath(relativePath, operation)],
        false,
      ),
      operation,
    );
  }

  async removeEmptyDirectory(relativePath) {
    const operation = "remove_empty_directory";
    return validateMutation(await this.execute(operation,
      ["remove-empty-directory", this.rootPath, requireRelativePath(relativePath, operation)], true), operation);
  }

  async publishExclusive(candidateRelativePath, targetRelativePath, expected = null) {
    return this.executeMutation(
      "publish_exclusive",
      "publish-exclusive",
      candidateRelativePath,
      targetRelativePath,
      expected,
    );
  }

  async exchangeEntries(firstRelativePath, secondRelativePath, expected = null) {
    return this.executeMutation(
      "exchange_entries",
      "exchange",
      firstRelativePath,
      secondRelativePath,
      expected,
    );
  }

  async moveExclusive(sourceRelativePath, destinationRelativePath, expected = null) {
    return this.executeMutation(
      "move_exclusive",
      "move-exclusive",
      sourceRelativePath,
      destinationRelativePath,
      expected,
    );
  }

  async executeMutation(operation, command, sourceRelativePath, destinationRelativePath, expected = null) {
    const source = requireRelativePath(sourceRelativePath, operation);
    const destination = requireRelativePath(destinationRelativePath, operation);
    if (source === destination) throw invalidRelativePath(operation);
    const args = [command, this.rootPath, source, destination];
    if (expected !== null) {
      for (const identity of [expected.source, expected.destination]) {
        if (identity === null) args.push("absent", "absent", "absent");
        else {
          if (!identity || identity.type !== "file" || !["device", "inode", "size"].every((key) => /^\d+$/.test(identity[key]))) {
            throw invalidRelativePath(operation);
          }
          args.push(identity.device, identity.inode, identity.size);
        }
      }
    }
    return validateMutation(
      await this.execute(operation, args, true),
      operation,
    );
  }

  async execute(operation, args, mutationPossible) {
    const request = Object.freeze({
      executable: this.helperExecutable,
      args: Object.freeze([...args]),
      shell: false,
      maxOutputBytes: MAX_SAFE_FILESYSTEM_OUTPUT_BYTES,
    });
    let response;
    try {
      response = await this.executor.execute(request);
    } catch (error) {
      const provablyNotStarted = error instanceof SafeFilesystemExecutionError
        && error.helperStarted === false;
      throw new SafeFilesystemError(
        SAFE_FILESYSTEM_ERROR_CODES.OPERATION_FAILED,
        "The native SafeFilesystem helper could not be executed.",
        {
          operation,
          mutationState: mutationPossible && !provablyNotStarted
            ? SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN
            : SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED,
          durability: mutationPossible && !provablyNotStarted
            ? SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN
            : SAFE_FILESYSTEM_DURABILITY_STATES.NOT_ATTEMPTED,
        },
      );
    }
    return parseResponse(response, operation, mutationPossible);
  }
}

module.exports = {
  MacOSSafeFilesystem,
  NATIVE_PATH_MAX_BYTES,
  SAFE_FILESYSTEM_DURABILITY_STATES,
  SAFE_FILESYSTEM_ERROR_CODES,
  SAFE_FILESYSTEM_MUTATION_STATES,
  SafeFilesystemError,
  validateSafeFilesystemRelativePath,
};
