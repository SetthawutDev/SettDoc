/*
 * Purpose: Combines destination observations with policy without silently choosing a replacement location.
 * Used by:
 *   - tests/engine/storage-destination-availability.test.cjs
 */
const KNOWN_AVAILABILITY = new Set([
  "available",
  "missing",
  "not_directory",
  "not_writable",
  "identity_mismatch",
  "probe_failed",
]);

class StorageDestinationUnavailableError extends Error {
  constructor(availability) {
    super("The configured storage destination is unavailable for managed writes.");
    this.name = "StorageDestinationUnavailableError";
    this.code = "STORAGE_DESTINATION_UNAVAILABLE";
    this.operation = "require_storage_destination";
    this.availability = availability;
  }
}

function isValidAvailabilityResult(value) {
  return value !== null
    && typeof value === "object"
    && !Array.isArray(value)
    && Object.isFrozen(value)
    && Object.keys(value).length === 3
    && Object.hasOwn(value, "status")
    && Object.hasOwn(value, "eligible")
    && Object.hasOwn(value, "evidence")
    && KNOWN_AVAILABILITY.has(value.status)
    && typeof value.eligible === "boolean"
    && value.eligible === (value.status === "available")
    && value.evidence !== null
    && typeof value.evidence === "object"
    && Object.isFrozen(value.evidence);
}

class StorageDestinationEligibilityGuard {
  constructor(options = {}) {
    if (typeof options.destinationProbe?.probeDestination !== "function") {
      throw new TypeError("A storage destination availability probe is required.");
    }
    this.destinationProbe = options.destinationProbe;
  }

  // Reject incomplete or inconsistent input at this boundary, before later operations can mistake
  // it for trusted evidence.
  async requireEligible(configuredDestination) {
    let result;
    try {
      result = await this.destinationProbe.probeDestination(configuredDestination);
    } catch {
      throw new StorageDestinationUnavailableError("probe_failed");
    }
    if (!isValidAvailabilityResult(result)
      || result.status !== "available"
      || result.eligible !== true) {
      throw new StorageDestinationUnavailableError(
        isValidAvailabilityResult(result) ? result.status : "probe_failed",
      );
    }
    return result;
  }
}

module.exports = {
  StorageDestinationEligibilityGuard,
  StorageDestinationUnavailableError,
};
