/*
 * Purpose: Checks storage destination availability behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const {
  DESTINATION_AVAILABILITY,
  DESTINATION_IDENTITY_EVIDENCE,
  StorageDestinationAvailabilityProbe,
  createConfiguredDestination,
} = require("../../packages/platform-macos/src/storage-destination-availability.cjs");
const {
  StorageDestinationEligibilityGuard,
} = require("../../packages/storage/src/storage-destination-eligibility.cjs");
const {
  SafePageCommitter,
} = require("../../packages/storage/src/safe-page-commit.cjs");
const {
  defaultSettings,
} = require("../../packages/storage/src/settings-repository.cjs");

async function temporaryRoot(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-destination-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

function configured(absolutePath, platformIdentity = null) {
  return createConfiguredDestination({ absolutePath, platformIdentity });
}

function evidence(overrides = {}) {
  return {
    exists: true,
    isDirectory: true,
    writable: true,
    identity: DESTINATION_IDENTITY_EVIDENCE.NOT_CONFIGURED,
    ...overrides,
  };
}

function fakeBoundary(response) {
  const calls = [];
  const platformProbe = {
    async probeDestination(destination) {
      calls.push(destination);
      if (response instanceof Error) throw response;
      return typeof response === "function" ? response(destination) : response;
    },
  };
  return {
    calls,
    probe: new StorageDestinationAvailabilityProbe({ platformProbe }),
  };
}

async function exists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

test("an existing writable destination with matching identity is eligible", async (t) => {
  const root = await temporaryRoot(t);
  const destination = configured(root, "opaque-destination-a");
  const boundary = fakeBoundary(evidence({
    identity: DESTINATION_IDENTITY_EVIDENCE.MATCHED,
  }));

  const result = await boundary.probe.probeDestination(destination);
  assert.equal(result.status, DESTINATION_AVAILABILITY.AVAILABLE);
  assert.equal(result.eligible, true);
});

test("a missing destination is unavailable and remains absent", async (t) => {
  const root = await temporaryRoot(t);
  const missing = path.join(root, "missing-destination");
  const destination = configured(missing, "opaque-destination-a");
  const boundary = fakeBoundary(evidence({
    exists: false,
    isDirectory: null,
    writable: null,
    identity: DESTINATION_IDENTITY_EVIDENCE.UNAVAILABLE,
  }));

  const result = await boundary.probe.probeDestination(destination);
  assert.equal(result.status, DESTINATION_AVAILABILITY.MISSING);
  assert.equal(result.eligible, false);
  assert.equal(await exists(missing), false);
  assert.equal(await exists(path.dirname(missing)), true);
});

test("a non-directory destination is unavailable", async (t) => {
  const root = await temporaryRoot(t);
  const filePath = path.join(root, "not-a-directory");
  await fs.writeFile(filePath, "synthetic", "utf8");
  const boundary = fakeBoundary(evidence({
    isDirectory: false,
    writable: null,
  }));

  const result = await boundary.probe.probeDestination(configured(filePath));
  assert.equal(result.status, DESTINATION_AVAILABILITY.NOT_DIRECTORY);
  assert.equal(result.eligible, false);
  assert.equal(await fs.readFile(filePath, "utf8"), "synthetic");
});

test("a non-writable probe result is unavailable without permission repair", async (t) => {
  const root = await temporaryRoot(t);
  const before = await fs.stat(root);
  const boundary = fakeBoundary(evidence({ writable: false }));

  const result = await boundary.probe.probeDestination(configured(root));
  const after = await fs.stat(root);
  assert.equal(result.status, DESTINATION_AVAILABILITY.NOT_WRITABLE);
  assert.equal(result.eligible, false);
  assert.equal(after.mode, before.mode);
});

test("an explicit opaque identity mismatch is unavailable", async (t) => {
  const root = await temporaryRoot(t);
  const destination = configured(root, "opaque-original-destination");
  const boundary = fakeBoundary(evidence({
    identity: DESTINATION_IDENTITY_EVIDENCE.MISMATCH,
  }));

  const result = await boundary.probe.probeDestination(destination);
  assert.equal(result.status, DESTINATION_AVAILABILITY.IDENTITY_MISMATCH);
  assert.equal(result.eligible, false);
});

test("matching opaque identity evidence is accepted without interpreting its format", async (t) => {
  const root = await temporaryRoot(t);
  const opaqueIdentity = "fake-platform-owned-locator-17";
  const boundary = fakeBoundary((destination) => evidence({
    identity: destination.platformIdentity === opaqueIdentity
      ? DESTINATION_IDENTITY_EVIDENCE.MATCHED
      : DESTINATION_IDENTITY_EVIDENCE.MISMATCH,
  }));

  const result = await boundary.probe.probeDestination(configured(root, opaqueIdentity));
  assert.equal(result.status, DESTINATION_AVAILABILITY.AVAILABLE);
  assert.equal(result.eligible, true);
});

test("path equality cannot override explicit identity mismatch evidence", async (t) => {
  const root = await temporaryRoot(t);
  const destination = configured(root, "opaque-original-destination");
  const boundary = fakeBoundary((received) => {
    assert.equal(received.absolutePath, destination.absolutePath);
    return evidence({ identity: DESTINATION_IDENTITY_EVIDENCE.MISMATCH });
  });

  const result = await boundary.probe.probeDestination(destination);
  assert.equal(result.status, DESTINATION_AVAILABILITY.IDENTITY_MISMATCH);
  assert.equal(result.eligible, false);
});

test("a platform probe failure fails closed without exposing its cause", async (t) => {
  const root = await temporaryRoot(t);
  const privateFailure = new Error(`private path unavailable: ${root}`);
  const boundary = fakeBoundary(privateFailure);

  const result = await boundary.probe.probeDestination(configured(root));
  assert.deepEqual(result, {
    status: DESTINATION_AVAILABILITY.PROBE_FAILED,
    eligible: false,
    evidence: {
      exists: null,
      isDirectory: null,
      writable: null,
      identity: DESTINATION_IDENTITY_EVIDENCE.UNAVAILABLE,
    },
  });
  assert.equal(JSON.stringify(result).includes(root), false);
});

test("invalid or incomplete probe evidence fails closed", async (t) => {
  const root = await temporaryRoot(t);
  const boundary = fakeBoundary({ exists: true, isDirectory: true });

  const result = await boundary.probe.probeDestination(configured(root));
  assert.equal(result.status, DESTINATION_AVAILABILITY.PROBE_FAILED);
  assert.equal(result.eligible, false);
});

test("unavailable checks do not mutate configured destination data", async (t) => {
  const root = await temporaryRoot(t);
  const destination = configured(path.join(root, "missing"), "opaque-destination-a");
  const before = JSON.stringify(destination);
  const boundary = fakeBoundary(evidence({
    exists: false,
    isDirectory: null,
    writable: null,
    identity: DESTINATION_IDENTITY_EVIDENCE.UNAVAILABLE,
  }));

  await boundary.probe.probeDestination(destination);
  assert.equal(JSON.stringify(destination), before);
  assert.equal(Object.isFrozen(destination), true);
});

test("ordinary internal-folder destinations work without configured identity", async (t) => {
  const root = await temporaryRoot(t);
  const internalFolder = path.join(root, "internal-user-folder");
  await fs.mkdir(internalFolder);
  const boundary = fakeBoundary(evidence());

  const result = await boundary.probe.probeDestination(configured(internalFolder));
  assert.equal(result.status, DESTINATION_AVAILABILITY.AVAILABLE);
  assert.equal(result.evidence.identity, DESTINATION_IDENTITY_EVIDENCE.NOT_CONFIGURED);
});

test("external-style fake destinations require no special-case mutation", async (t) => {
  const root = await temporaryRoot(t);
  const externalStyle = path.join(root, "synthetic-mounted-storage", "DocNest");
  await fs.mkdir(externalStyle, { recursive: true });
  const marker = path.join(externalStyle, "existing-marker");
  await fs.writeFile(marker, "unchanged", "utf8");
  const boundary = fakeBoundary(evidence({
    identity: DESTINATION_IDENTITY_EVIDENCE.MATCHED,
  }));

  const result = await boundary.probe.probeDestination(
    configured(externalStyle, "opaque-external-destination"),
  );
  assert.equal(result.eligible, true);
  assert.equal(await fs.readFile(marker, "utf8"), "unchanged");
  assert.deepEqual(await fs.readdir(externalStyle), ["existing-marker"]);
});

test("availability results and nested evidence are immutable snapshots", async (t) => {
  const root = await temporaryRoot(t);
  const mutableEvidence = evidence();
  const boundary = fakeBoundary(mutableEvidence);
  const result = await boundary.probe.probeDestination(configured(root));
  mutableEvidence.writable = false;

  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.evidence), true);
  assert.equal(result.evidence.writable, true);
  result.evidence.writable = false;
  assert.equal(result.evidence.writable, true);
});

test("the injected platform probe receives immutable configuration and performs no implicit writes", async (t) => {
  const root = await temporaryRoot(t);
  const destinationPath = path.join(root, "observed-only");
  const boundary = fakeBoundary((destination) => {
    assert.equal(Object.isFrozen(destination), true);
    assert.equal(destination.absolutePath, destinationPath);
    return evidence({
      exists: false,
      isDirectory: null,
      writable: null,
      identity: DESTINATION_IDENTITY_EVIDENCE.NOT_CONFIGURED,
    });
  });

  await boundary.probe.probeDestination(configured(destinationPath));
  assert.equal(await exists(destinationPath), false);
  assert.equal(boundary.calls.length, 1);
});

test("storage eligibility guard rejects every unavailable classification", async (t) => {
  const root = await temporaryRoot(t);
  for (const status of [
    DESTINATION_AVAILABILITY.MISSING,
    DESTINATION_AVAILABILITY.NOT_DIRECTORY,
    DESTINATION_AVAILABILITY.NOT_WRITABLE,
    DESTINATION_AVAILABILITY.IDENTITY_MISMATCH,
    DESTINATION_AVAILABILITY.PROBE_FAILED,
  ]) {
    const unavailable = Object.freeze({
      status,
      eligible: false,
      evidence: Object.freeze({ marker: "synthetic" }),
    });
    const guard = new StorageDestinationEligibilityGuard({
      destinationProbe: { async probeDestination() { return unavailable; } },
    });
    await assert.rejects(
      guard.requireEligible(configured(root)),
      (error) => error.code === "STORAGE_DESTINATION_UNAVAILABLE"
        && error.availability === status
        && !error.message.includes(root),
    );
  }
});

test("storage eligibility guard accepts a valid available destination", async (t) => {
  const root = await temporaryRoot(t);
  const boundary = fakeBoundary(evidence());
  const guard = new StorageDestinationEligibilityGuard({ destinationProbe: boundary.probe });

  const result = await guard.requireEligible(configured(root));
  assert.equal(result.status, DESTINATION_AVAILABILITY.AVAILABLE);
  assert.equal(result.eligible, true);
});

test("storage eligibility guard treats provider errors and malformed results as probe failure", async (t) => {
  const root = await temporaryRoot(t);
  const throwingGuard = new StorageDestinationEligibilityGuard({
    destinationProbe: { async probeDestination() { throw new Error("private failure"); } },
  });
  const malformedGuard = new StorageDestinationEligibilityGuard({
    destinationProbe: { async probeDestination() { return { status: "available", eligible: true }; } },
  });

  await assert.rejects(
    throwingGuard.requireEligible(configured(root)),
    (error) => error.availability === DESTINATION_AVAILABILITY.PROBE_FAILED,
  );
  await assert.rejects(
    malformedGuard.requireEligible(configured(root)),
    (error) => error.availability === DESTINATION_AVAILABILITY.PROBE_FAILED,
  );
});

test("existing Safe Commit missing-root behavior remains fail-closed", async (t) => {
  const root = await temporaryRoot(t);
  const missing = path.join(root, "missing-safe-commit-root");

  await assert.rejects(
    new SafePageCommitter().requireStorageRoot(missing),
    (error) => error.code === "STORAGE_UNAVAILABLE",
  );
  assert.equal(await exists(missing), false);
});

test("Capability 11A settings schema remains unchanged and has no guessed identity field", () => {
  const settings = defaultSettings();
  assert.deepEqual(Object.keys(settings), [
    "schemaVersion",
    "mainFolder",
    "startAtLogin",
    "globallyPaused",
    "connection",
    "projects",
  ]);
  assert.equal(Object.hasOwn(settings, "platformIdentity"), false);
  assert.equal(Object.hasOwn(settings, "destinationIdentity"), false);
});

test("destination boundary source has no mutation, volume enumeration, Keychain, Notion, Electron, or bookmark code", async () => {
  const platformSource = await fs.readFile(
    path.join(__dirname, "../../packages/platform-macos/src/storage-destination-availability.cjs"),
    "utf8",
  );
  const guardSource = await fs.readFile(
    path.join(__dirname, "../../packages/storage/src/storage-destination-eligibility.cjs"),
    "utf8",
  );
  const source = platformSource + guardSource;

  assert.doesNotMatch(source, /node:fs|mkdir|rename|unlink|chmod|readdir|\/Volumes|security-scoped|bookmark|Keychain|@notionhq|fetch\s*\(|electron/i);
});
