/*
 * Purpose: Normalizes observational destination evidence and fails closed when evidence is incomplete.
 * Used by:
 *   - tests/engine/storage-destination-availability.test.cjs
 */
const path = require("node:path");

const DESTINATION_AVAILABILITY = Object.freeze({
  AVAILABLE: "available",
  MISSING: "missing",
  NOT_DIRECTORY: "not_directory",
  NOT_WRITABLE: "not_writable",
  IDENTITY_MISMATCH: "identity_mismatch",
  PROBE_FAILED: "probe_failed",
});

const DESTINATION_IDENTITY_EVIDENCE = Object.freeze({
  MATCHED: "matched",
  MISMATCH: "mismatch",
  NOT_CONFIGURED: "not_configured",
  UNAVAILABLE: "unavailable",
});

const CONFIGURED_DESTINATION_KEYS = new Set(["absolutePath", "platformIdentity"]);
const PROBE_EVIDENCE_KEYS = new Set(["exists", "isDirectory", "writable", "identity"]);
const IDENTITY_EVIDENCE_VALUES = new Set(Object.values(DESTINATION_IDENTITY_EVIDENCE));

function hasExactKeys(value, keys) {
  return value !== null
    && typeof value === "object"
    && !Array.isArray(value)
    && Object.keys(value).length === keys.size
    && Object.keys(value).every((key) => keys.has(key));
}

function createConfiguredDestination(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("A configured storage destination is required.");
  }
  const absolutePath = input.absolutePath;
  const platformIdentity = input.platformIdentity ?? null;
  if (typeof absolutePath !== "string"
    || absolutePath.length === 0
    || absolutePath.trim() !== absolutePath
    || /[\u0000-\u001f\u007f]/.test(absolutePath)
    || !path.isAbsolute(absolutePath)) {
    throw new TypeError("The configured storage destination path must be absolute.");
  }
  if (platformIdentity !== null
    && (typeof platformIdentity !== "string"
      || platformIdentity.length === 0
      || platformIdentity.trim() !== platformIdentity
      || /[\u0000-\u001f\u007f]/.test(platformIdentity))) {
    throw new TypeError("The opaque platform destination identity is invalid.");
  }
  return Object.freeze({ absolutePath, platformIdentity });
}

function assertConfiguredDestination(destination) {
  if (!hasExactKeys(destination, CONFIGURED_DESTINATION_KEYS)
    || !Object.isFrozen(destination)) {
    throw new TypeError("An immutable configured storage destination is required.");
  }
  return createConfiguredDestination(destination);
}

function frozenEvidence(exists, isDirectory, writable, identity) {
  return Object.freeze({ exists, isDirectory, writable, identity });
}

function availability(status, evidence) {
  return Object.freeze({
    status,
    eligible: status === DESTINATION_AVAILABILITY.AVAILABLE,
    evidence,
  });
}

function failedAvailability() {
  return availability(
    DESTINATION_AVAILABILITY.PROBE_FAILED,
    frozenEvidence(null, null, null, DESTINATION_IDENTITY_EVIDENCE.UNAVAILABLE),
  );
}

function normalizeProbeEvidence(value, destination) {
  if (!hasExactKeys(value, PROBE_EVIDENCE_KEYS)
    || (typeof value.exists !== "boolean")
    || (value.isDirectory !== null && typeof value.isDirectory !== "boolean")
    || (value.writable !== null && typeof value.writable !== "boolean")
    || !IDENTITY_EVIDENCE_VALUES.has(value.identity)) {
    return failedAvailability();
  }

  const evidence = frozenEvidence(
    value.exists,
    value.isDirectory,
    value.writable,
    value.identity,
  );
  const identityConfigured = destination.platformIdentity !== null;

  if (!value.exists) {
    if (value.isDirectory !== null
      || value.writable !== null
      || (identityConfigured
        ? value.identity !== DESTINATION_IDENTITY_EVIDENCE.UNAVAILABLE
        : value.identity !== DESTINATION_IDENTITY_EVIDENCE.NOT_CONFIGURED)) {
      return failedAvailability();
    }
    return availability(DESTINATION_AVAILABILITY.MISSING, evidence);
  }

  if (value.isDirectory === false) {
    if (value.writable !== null) return failedAvailability();
    return availability(DESTINATION_AVAILABILITY.NOT_DIRECTORY, evidence);
  }
  if (value.isDirectory !== true) return failedAvailability();

  if (value.writable === false) {
    return availability(DESTINATION_AVAILABILITY.NOT_WRITABLE, evidence);
  }
  if (value.writable !== true) return failedAvailability();

  if (identityConfigured) {
    if (value.identity === DESTINATION_IDENTITY_EVIDENCE.MISMATCH) {
      return availability(DESTINATION_AVAILABILITY.IDENTITY_MISMATCH, evidence);
    }
    if (value.identity !== DESTINATION_IDENTITY_EVIDENCE.MATCHED) {
      return failedAvailability();
    }
  } else if (value.identity !== DESTINATION_IDENTITY_EVIDENCE.NOT_CONFIGURED) {
    return failedAvailability();
  }

  return availability(DESTINATION_AVAILABILITY.AVAILABLE, evidence);
}

class StorageDestinationAvailabilityProbe {
  constructor(options = {}) {
    if (typeof options.platformProbe?.probeDestination !== "function") {
      throw new TypeError("An injected observational platform destination probe is required.");
    }
    this.platformProbe = options.platformProbe;
  }

  async probeDestination(configuredDestination) {
    const destination = assertConfiguredDestination(configuredDestination);
    let evidence;
    try {
      evidence = await this.platformProbe.probeDestination(destination);
    } catch {
      return failedAvailability();
    }
    return normalizeProbeEvidence(evidence, destination);
  }
}

module.exports = {
  DESTINATION_AVAILABILITY,
  DESTINATION_IDENTITY_EVIDENCE,
  StorageDestinationAvailabilityProbe,
  createConfiguredDestination,
};
