const { readJournalObservation, rememberJournalObservation } = require("./journal-read-cache.cjs");
const { withJournalRead } = require("./journal-read-cache.cjs");
const { constants } = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");

const {
  SAFE_FILESYSTEM_DURABILITY_STATES,
  SAFE_FILESYSTEM_MUTATION_STATES,
  validateSafeFilesystemRelativePath,
} = require("../../platform-macos/src/safe-filesystem.cjs");
const { validateManifest } = require("./safe-page-commit.cjs");

const TRANSACTION_SCHEMA_VERSION = 1;
const STATE_DIRECTORY = ".docnest";
const TRANSACTIONS_DIRECTORY = ".docnest/transactions";
const QUARANTINE_DIRECTORY = ".docnest/quarantine";
const MANIFEST_RELATIVE_PATH = ".docnest/manifest.json";
const HASH_PATTERN = /^[a-f0-9]{64}$/;
const SAFE_COMPONENT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const TRANSACTION_PHASES = Object.freeze({
  PREPARED: "prepared",
  MUTATION_NOT_APPLIED: "mutation_not_applied",
  MUTATION_APPLIED: "mutation_applied",
  MUTATION_UNKNOWN: "mutation_unknown",
  MANIFEST_ADVANCED: "manifest_advanced",
});
const PHASE_VALUES = new Set(Object.values(TRANSACTION_PHASES));
const OPERATION_VALUES = new Set(["manifest_create", "manifest_replace"]);
const MUTATION_VALUES = new Set(Object.values(SAFE_FILESYSTEM_MUTATION_STATES));
const DURABILITY_VALUES = new Set(Object.values(SAFE_FILESYSTEM_DURABILITY_STATES));
const RECORD_KEYS = new Set([
  "schemaVersion",
  "transactionId",
  "recordSequence",
  "operation",
  "projectId",
  "pageId",
  "ownershipGeneration",
  "paths",
  "expectedPriorEvidence",
  "candidateEvidence",
  "phase",
  "mutationState",
  "durability",
]);
const PATH_KEYS = new Set(["manifestRelativePath", "candidateRelativePath"]);
const EVIDENCE_KEYS = new Set(["sha256", "identity"]);
const IDENTITY_KEYS = new Set(["type", "device", "inode", "size"]);

// This layer durably orders synchronized, immutable evidence before namespace
// mutation and verifies exact object identities afterward. SafeFilesystem makes
// the namespace change atomic; its durability value remains authoritative and
// is never promoted beyond "unknown" or "failed" here. Captured byte-bearing
// objects are deliberately retained.

class SafeTransactionMetadataError extends Error {
  constructor(code, message, options = {}) {
    super(message);
    this.name = "SafeTransactionMetadataError";
    this.code = code;
    for (const key of [
      "transactionId",
      "mutationState",
      "durability",
      "stagedRelativePath",
    ]) {
      if (options[key] !== undefined) this[key] = options[key];
    }
  }
}

function hasExactKeys(value, keys) {
  return value !== null
    && typeof value === "object"
    && !Array.isArray(value)
    && Object.keys(value).length === keys.size
    && Object.keys(value).every((key) => keys.has(key));
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function isMissing(error) {
  return error?.code === "ENOENT";
}

function requireIdentityString(value, name, nullable = false) {
  if (nullable && value === null) return null;
  if (typeof value !== "string"
    || value.length === 0
    || value.length > 256
    || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new SafeTransactionMetadataError("INVALID_TRANSACTION", `${name} is invalid.`);
  }
  return value;
}

function requireSafeComponent(value, name) {
  if (typeof value !== "string" || !SAFE_COMPONENT_PATTERN.test(value)) {
    throw new SafeTransactionMetadataError("INVALID_TRANSACTION", `${name} is invalid.`);
  }
  return value;
}

function requireStorageRelativePath(value, options = {}) {
  let canonical;
  try {
    canonical = validateSafeFilesystemRelativePath(value);
  } catch {
    throw new SafeTransactionMetadataError(
      "INVALID_PATH",
      "The Storage relative path is not canonical.",
    );
  }
  if (!options.internal && canonical.split("/")[0] === STATE_DIRECTORY) {
    throw new SafeTransactionMetadataError(
      "RESERVED_PATH",
      "The Storage relative path targets reserved metadata.",
    );
  }
  return canonical;
}

function validateIdentity(value) {
  if (!hasExactKeys(value, IDENTITY_KEYS)
    || value.type !== "file"
    || !/^\d+$/.test(value.device)
    || !/^\d+$/.test(value.inode)
    || !/^\d+$/.test(value.size)) {
    throw new SafeTransactionMetadataError(
      "INVALID_TRANSACTION",
      "Transaction object identity evidence is invalid.",
    );
  }
  return Object.freeze({ ...value });
}

function validateEvidence(value, nullable = false) {
  if (nullable && value === null) return null;
  if (!hasExactKeys(value, EVIDENCE_KEYS) || !HASH_PATTERN.test(value.sha256 || "")) {
    throw new SafeTransactionMetadataError(
      "INVALID_TRANSACTION",
      "Transaction hash evidence is invalid.",
    );
  }
  return Object.freeze({ sha256: value.sha256, identity: validateIdentity(value.identity) });
}

function validatePhaseState(phase, mutationState, durability) {
  if (!PHASE_VALUES.has(phase)
    || !MUTATION_VALUES.has(mutationState)
    || !DURABILITY_VALUES.has(durability)) {
    return false;
  }
  if (phase === TRANSACTION_PHASES.PREPARED) {
    return mutationState === SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED
      && durability === SAFE_FILESYSTEM_DURABILITY_STATES.NOT_ATTEMPTED;
  }
  if (phase === TRANSACTION_PHASES.MUTATION_NOT_APPLIED) {
    return mutationState === SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED
      && durability === SAFE_FILESYSTEM_DURABILITY_STATES.NOT_ATTEMPTED;
  }
  if (phase === TRANSACTION_PHASES.MUTATION_UNKNOWN) {
    return mutationState === SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN
      && durability === SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN;
  }
  return mutationState === SAFE_FILESYSTEM_MUTATION_STATES.APPLIED
    && (durability === SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN
      || durability === SAFE_FILESYSTEM_DURABILITY_STATES.FAILED);
}

function createTransactionRecord(input) {
  if (!hasExactKeys(input, RECORD_KEYS)
    || input.schemaVersion !== TRANSACTION_SCHEMA_VERSION
    || !Number.isInteger(input.recordSequence)
    || input.recordSequence < 1
    || !OPERATION_VALUES.has(input.operation)
    || !hasExactKeys(input.paths, PATH_KEYS)
    || !validatePhaseState(input.phase, input.mutationState, input.durability)) {
    throw new SafeTransactionMetadataError(
      "INVALID_TRANSACTION",
      "The transaction record is invalid or unsupported.",
    );
  }

  const transactionId = requireSafeComponent(input.transactionId, "transactionId");
  const manifestRelativePath = requireStorageRelativePath(
    input.paths.manifestRelativePath,
    { internal: true },
  );
  const candidateRelativePath = requireStorageRelativePath(
    input.paths.candidateRelativePath,
    { internal: true },
  );
  if (manifestRelativePath !== MANIFEST_RELATIVE_PATH
    || !candidateRelativePath.startsWith(`${QUARANTINE_DIRECTORY}/${transactionId}-`)) {
    throw new SafeTransactionMetadataError(
      "INVALID_TRANSACTION",
      "The transaction metadata paths are not authorized.",
    );
  }

  const expectedPriorEvidence = validateEvidence(input.expectedPriorEvidence, true);
  if ((input.operation === "manifest_create" && expectedPriorEvidence !== null)
    || (input.operation === "manifest_replace" && expectedPriorEvidence === null)) {
    throw new SafeTransactionMetadataError(
      "INVALID_TRANSACTION",
      "The manifest operation does not match its prior evidence.",
    );
  }

  return Object.freeze({
    schemaVersion: TRANSACTION_SCHEMA_VERSION,
    transactionId,
    recordSequence: input.recordSequence,
    operation: input.operation,
    projectId: requireIdentityString(input.projectId, "projectId"),
    pageId: requireIdentityString(input.pageId, "pageId", true),
    ownershipGeneration: requireIdentityString(
      input.ownershipGeneration,
      "ownershipGeneration",
      true,
    ),
    paths: Object.freeze({ manifestRelativePath, candidateRelativePath }),
    expectedPriorEvidence,
    candidateEvidence: validateEvidence(input.candidateEvidence),
    phase: input.phase,
    mutationState: input.mutationState,
    durability: input.durability,
  });
}

function nextRecord(previous, phase, mutationState, durability) {
  return createTransactionRecord({
    ...previous,
    recordSequence: previous.recordSequence + 1,
    phase,
    mutationState,
    durability,
  });
}

function serializeJson(value) {
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function identityFromInspection(entry) {
  if (!entry?.exists || entry.type !== "file") return null;
  return Object.freeze({
    type: entry.type,
    device: entry.device,
    inode: entry.inode,
    size: entry.size,
  });
}

function identityFromStat(status, type = "file") {
  return Object.freeze({
    type,
    device: String(status.dev),
    inode: String(status.ino),
    size: String(status.size),
  });
}

function sameIdentity(left, right) {
  return left !== null
    && right !== null
    && left.type === right.type
    && left.device === right.device
    && left.inode === right.inode
    && left.size === right.size;
}

function sameEvidence(left, right) {
  return left !== null
    && right !== null
    && left.sha256 === right.sha256
    && sameIdentity(left.identity, right.identity);
}

function recordEvidence(observation) {
  if (!observation) return null;
  return Object.freeze({ sha256: observation.sha256, identity: observation.identity });
}

function immutableRecordFields(record) {
  return JSON.stringify({
    schemaVersion: record.schemaVersion,
    transactionId: record.transactionId,
    operation: record.operation,
    projectId: record.projectId,
    pageId: record.pageId,
    ownershipGeneration: record.ownershipGeneration,
    paths: record.paths,
    expectedPriorEvidence: record.expectedPriorEvidence,
    candidateEvidence: record.candidateEvidence,
  });
}

function transitionAllowed(previous, next) {
  if (next.recordSequence !== previous.recordSequence + 1) return false;
  if (immutableRecordFields(previous) !== immutableRecordFields(next)) return false;
  if (previous.phase === TRANSACTION_PHASES.PREPARED) {
    return [
      TRANSACTION_PHASES.MUTATION_NOT_APPLIED,
      TRANSACTION_PHASES.MUTATION_APPLIED,
      TRANSACTION_PHASES.MUTATION_UNKNOWN,
    ].includes(next.phase);
  }
  if (previous.phase === TRANSACTION_PHASES.MUTATION_UNKNOWN) {
    return [
      TRANSACTION_PHASES.MUTATION_NOT_APPLIED,
      TRANSACTION_PHASES.MUTATION_APPLIED,
    ].includes(next.phase);
  }
  return previous.phase === TRANSACTION_PHASES.MUTATION_APPLIED
    && next.phase === TRANSACTION_PHASES.MANIFEST_ADVANCED;
}

function validateManifestForPublication(value) {
  let validated;
  try {
    validated = validateManifest(value);
    for (const page of validated.pages) {
      requireStorageRelativePath(page.targetRelativePath);
      for (const asset of page.assets || []) {
        requireStorageRelativePath(asset.targetRelativePath);
      }
    }
  } catch (error) {
    if (error instanceof SafeTransactionMetadataError) throw error;
    throw new SafeTransactionMetadataError("INVALID_MANIFEST", "The manifest is invalid.");
  }
  return validated;
}

class SafeTransactionMetadataStore {
  constructor(options = {}) {
    this.fs = options.fileSystem || fs;
    this.randomId = options.randomId || randomUUID;
    this.checkpoint = options.checkpoint || (async () => {});
    if (typeof options.safeFilesystemFactory !== "function") {
      throw new TypeError("A SafeFilesystem factory is required.");
    }
    if (typeof this.randomId !== "function" || typeof this.checkpoint !== "function") {
      throw new TypeError("Valid transaction metadata dependencies are required.");
    }
    this.safeFilesystemFactory = options.safeFilesystemFactory;
  }

  async requireStorageRoot(storageRoot) {
    if (typeof storageRoot !== "string" || storageRoot.length === 0) {
      throw new SafeTransactionMetadataError(
        "STORAGE_UNAVAILABLE",
        "The configured storage root is unavailable.",
      );
    }
    try {
      const root = await this.fs.realpath(storageRoot);
      const status = await this.fs.stat(root);
      if (!status.isDirectory()) throw new Error("not a directory");
      return root;
    } catch {
      throw new SafeTransactionMetadataError(
        "STORAGE_UNAVAILABLE",
        "The configured storage root is unavailable.",
      );
    }
  }

  async safeFilesystem(root) {
    const safeFilesystem = await this.safeFilesystemFactory(root);
    if (!safeFilesystem
      || typeof safeFilesystem.inspectEntry !== "function"
      || typeof safeFilesystem.publishExclusive !== "function"
      || typeof safeFilesystem.exchangeEntries !== "function") {
      throw new TypeError("A complete SafeFilesystem implementation is required.");
    }
    return safeFilesystem;
  }

  absolutePath(root, relativePath) {
    const canonical = requireStorageRelativePath(relativePath, { internal: true });
    return path.join(root, ...canonical.split("/"));
  }

  async syncDirectory(root, relativeDirectory, safeFilesystem) {
    const absolute = relativeDirectory === ""
      ? root
      : this.absolutePath(root, relativeDirectory);
    let handle;
    try {
      handle = await this.fs.open(
        absolute,
        constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
      );
      const status = await handle.stat({ bigint: true });
      const expected = identityFromStat(status, "directory");
      if (relativeDirectory !== "") {
        const before = await safeFilesystem.inspectEntry(relativeDirectory);
        const actual = before.exists
          ? { type: before.type, device: before.device, inode: before.inode, size: before.size }
          : null;
        if (!sameIdentity(actual, expected)) throw new Error("directory identity changed");
      }
      await handle.sync();
      if (relativeDirectory !== "") {
        const after = await safeFilesystem.inspectEntry(relativeDirectory);
        const actual = after.exists
          ? { type: after.type, device: after.device, inode: after.inode, size: after.size }
          : null;
        if (!sameIdentity(actual, expected)) throw new Error("directory identity changed");
      }
    } catch {
      throw new SafeTransactionMetadataError(
        "DURABILITY_FAILED",
        "Metadata directory synchronization could not be proven.",
      );
    } finally {
      if (handle) await handle.close().catch(() => {});
    }
  }

  async ensureDirectory(root, relativeDirectory, safeFilesystem) {
    const canonical = requireStorageRelativePath(relativeDirectory, { internal: true });
    const segments = canonical.split("/");
    let currentRelative = "";
    for (const segment of segments) {
      const parentRelative = currentRelative;
      currentRelative = currentRelative ? `${currentRelative}/${segment}` : segment;
      const absolute = this.absolutePath(root, currentRelative);
      let created = false;
      try {
        const status = await this.fs.lstat(absolute);
        if (status.isSymbolicLink() || !status.isDirectory()) throw new Error("unsafe directory");
      } catch (error) {
        if (!isMissing(error)) {
          throw new SafeTransactionMetadataError(
            "UNSAFE_METADATA_PATH",
            "A metadata path component is unsafe.",
          );
        }
        try {
          await this.fs.mkdir(absolute, { mode: 0o700 });
          created = true;
        } catch (mkdirError) {
          if (mkdirError?.code !== "EEXIST") {
            throw new SafeTransactionMetadataError(
              "METADATA_DIRECTORY_FAILED",
              "A metadata directory could not be created.",
            );
          }
        }
      }
      const inspected = await safeFilesystem.inspectEntry(currentRelative);
      if (!inspected.exists || inspected.type !== "directory") {
        throw new SafeTransactionMetadataError(
          "UNSAFE_METADATA_PATH",
          "A metadata path component is unsafe.",
        );
      }
      if (created) await this.syncDirectory(root, parentRelative, safeFilesystem);
    }
  }

  async ensureLayout(root, safeFilesystem, transactionId = null) {
    await this.ensureDirectory(root, STATE_DIRECTORY, safeFilesystem);
    await this.ensureDirectory(root, TRANSACTIONS_DIRECTORY, safeFilesystem);
    await this.ensureDirectory(root, QUARANTINE_DIRECTORY, safeFilesystem);
    if (transactionId !== null) {
      requireSafeComponent(transactionId, "transactionId");
      await this.ensureDirectory(
        root,
        `${TRANSACTIONS_DIRECTORY}/${transactionId}`,
        safeFilesystem,
      );
    }
  }

  async observeFile(root, relativePath, safeFilesystem) {
    const canonical = requireStorageRelativePath(relativePath, { internal: true });
    const cached = await readJournalObservation(root, canonical, this.fs);
    if (cached) return cached;
    const before = await safeFilesystem.inspectEntry(canonical);
    if (!before.exists) return null;
    if (before.type !== "file") {
      throw new SafeTransactionMetadataError(
        "UNEXPECTED_METADATA_OBJECT",
        "A metadata object is not a regular file.",
      );
    }

    let handle;
    try {
      handle = await this.fs.open(
        this.absolutePath(root, canonical),
        constants.O_RDONLY | constants.O_NOFOLLOW,
      );
      const status = await handle.stat({ bigint: true });
      if (status.nlink !== 1n) throw new Error("multiply linked metadata object");
      const handleIdentity = identityFromStat(status);
      const inspectedIdentity = identityFromInspection(before);
      if (!sameIdentity(handleIdentity, inspectedIdentity)) throw new Error("identity changed");
      const bytes = await handle.readFile();
      const after = await safeFilesystem.inspectEntry(canonical);
      if (!sameIdentity(identityFromInspection(after), inspectedIdentity)) {
        throw new Error("identity changed");
      }
      const observation = Object.freeze({
        sha256: sha256(bytes),
        identity: inspectedIdentity,
        bytes,
      });
      rememberJournalObservation(root, canonical, observation);
      return observation;
    } catch (error) {
      if (error instanceof SafeTransactionMetadataError) throw error;
      throw new SafeTransactionMetadataError(
        "EVIDENCE_UNSTABLE",
        "Metadata object evidence changed during inspection.",
      );
    } finally {
      if (handle) await handle.close().catch(() => {});
    }
  }

  async writeExclusiveSynced(root, relativePath, bytes, safeFilesystem) {
    const canonical = requireStorageRelativePath(relativePath, { internal: true });
    let handle;
    try {
      handle = await this.fs.open(
        this.absolutePath(root, canonical),
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o600,
      );
      await handle.writeFile(bytes);
      await handle.sync();
    } catch (error) {
      throw new SafeTransactionMetadataError(
        error?.code === "EEXIST" ? "STAGING_COLLISION" : "STAGING_FAILED",
        "A metadata staging object could not be written safely.",
        { stagedRelativePath: canonical },
      );
    } finally {
      if (handle) await handle.close().catch(() => {});
    }

    const expectedHash = sha256(bytes);
    const observation = await this.observeFile(root, canonical, safeFilesystem);
    if (!observation || observation.sha256 !== expectedHash) {
      throw new SafeTransactionMetadataError(
        "STAGED_WRITE_INVALID",
        "The staged metadata object could not be verified.",
        { stagedRelativePath: canonical },
      );
    }
    await this.syncDirectory(root, path.posix.dirname(canonical), safeFilesystem);
    const durableObservation = await this.observeFile(root, canonical, safeFilesystem);
    if (!sameEvidence(recordEvidence(durableObservation), recordEvidence(observation))) {
      throw new SafeTransactionMetadataError(
        "STAGED_WRITE_INVALID",
        "The staged metadata object changed during synchronization.",
        { stagedRelativePath: canonical },
      );
    }
    return durableObservation;
  }

  async publishImmutable(root, relativePath, bytes, safeFilesystem) {
    const existing = await this.observeFile(root, relativePath, safeFilesystem);
    if (existing) {
      if (!existing.bytes.equals(bytes)) throw new SafeTransactionMetadataError("METADATA_COLLISION", "Immutable metadata differs.");
      return existing;
    }
    const directory = path.posix.dirname(relativePath);
    await this.ensureDirectory(root, directory, safeFilesystem);
    const stage = `${directory}/.stage-${this.randomId()}`;
    await this.writeExclusiveSynced(root, stage, bytes, safeFilesystem);
    const result = await safeFilesystem.publishExclusive(stage, relativePath);
    if (result.mutationState !== "applied" || result.durability === "failed") {
      throw new SafeTransactionMetadataError("DURABILITY_FAILED", "Immutable metadata publication is uncertain.");
    }
    await this.syncDirectory(root, directory, safeFilesystem);
    const verified = await this.observeFile(root, relativePath, safeFilesystem);
    if (!verified?.bytes.equals(bytes)) throw new SafeTransactionMetadataError("EVIDENCE_UNSTABLE", "Immutable metadata changed.");
    return verified;
  }

  async syncObservedFile(root, relativePath, expected, safeFilesystem) {
    const before = await this.observeFile(root, relativePath, safeFilesystem);
    if (!sameEvidence(recordEvidence(before), expected)) throw new SafeTransactionMetadataError("EVIDENCE_UNSTABLE", "File evidence changed before synchronization.");
    const handle = await this.fs.open(this.absolutePath(root, relativePath), constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const status = await handle.stat({ bigint: true });
      if (status.nlink !== 1n || !sameIdentity(identityFromStat(status), expected.identity)) {
        throw new SafeTransactionMetadataError("EVIDENCE_UNSTABLE", "File identity changed before synchronization.");
      }
      await handle.sync();
    } finally { await handle.close(); }
    const after = await this.observeFile(root, relativePath, safeFilesystem);
    if (!sameEvidence(recordEvidence(after), expected)) throw new SafeTransactionMetadataError("EVIDENCE_UNSTABLE", "File evidence changed during synchronization.");
  }

  async syncMutationDirectories(root, relativePaths, safeFilesystem) {
    for (const directory of new Set(relativePaths.map((relative) => path.posix.dirname(relative)))) {
      await this.syncDirectory(root, directory === "." ? "" : directory, safeFilesystem);
    }
  }

  // Only committed authoritative-bundle transaction captures may use this.
  // There is no namespace deletion: open the known inode without following,
  // verify its private/single-link identity, then discard transient displaced
  // bytes through that descriptor. Restart safely repeats a completed discard.
  async discardCommittedCapture(root, relativePath, expected, safeFilesystem) {
    if (!relativePath.startsWith(`${QUARANTINE_DIRECTORY}/`)) {
      throw new SafeTransactionMetadataError("INVALID_PATH", "Only transaction captures may be discarded.");
    }
    const observed = await this.observeFile(root, relativePath, safeFilesystem);
    if (!observed || observed.identity.device !== expected.identity.device
      || observed.identity.inode !== expected.identity.inode
      || (observed.identity.size !== "0" && !sameEvidence(recordEvidence(observed), expected))) {
      throw new SafeTransactionMetadataError("EVIDENCE_UNSTABLE", "Transaction capture identity changed.");
    }
    const handle = await this.fs.open(this.absolutePath(root, relativePath), constants.O_WRONLY | constants.O_NOFOLLOW);
    try {
      const status = await handle.stat({ bigint: true });
      if (status.nlink !== 1n || String(status.dev) !== expected.identity.device
        || String(status.ino) !== expected.identity.inode) {
        throw new SafeTransactionMetadataError("EVIDENCE_UNSTABLE", "Transaction capture identity changed.");
      }
      await handle.truncate(0);
      await handle.sync();
    } finally { await handle.close(); }
  }

  transactionDirectory(transactionId) {
    return `${TRANSACTIONS_DIRECTORY}/${requireSafeComponent(transactionId, "transactionId")}`;
  }

  recordRelativePath(record) {
    return `${this.transactionDirectory(record.transactionId)}/${String(record.recordSequence)
      .padStart(4, "0")}-${record.phase}.json`;
  }

  async classifyExclusivePublication(root, targetPath, stagedPath, stagedEvidence, safeFilesystem) {
    const [target, staged] = await Promise.all([
      this.observeFile(root, targetPath, safeFilesystem),
      this.observeFile(root, stagedPath, safeFilesystem),
    ]);
    const targetIsCandidate = sameEvidence(recordEvidence(target), recordEvidence(stagedEvidence));
    const stagedIsCandidate = sameEvidence(recordEvidence(staged), recordEvidence(stagedEvidence));
    if (targetIsCandidate && staged === null) return "applied";
    if (!targetIsCandidate && stagedIsCandidate) return "not_applied";
    return "unknown";
  }

  async publishRecordLocked(root, record, safeFilesystem) {
    const validated = createTransactionRecord(record);
    const targetRelativePath = this.recordRelativePath(validated);
    const stageId = requireSafeComponent(this.randomId(), "record stage identity");
    const stagedRelativePath = `${this.transactionDirectory(validated.transactionId)}/.stage-${String(
      validated.recordSequence,
    ).padStart(4, "0")}-${stageId}.json`;
    const bytes = serializeJson(validated);
    const stagedEvidence = await this.writeExclusiveSynced(
      root,
      stagedRelativePath,
      bytes,
      safeFilesystem,
    );

    let mutationState;
    try {
      const result = await safeFilesystem.publishExclusive(stagedRelativePath, targetRelativePath);
      mutationState = result.mutationState;
    } catch (error) {
      mutationState = MUTATION_VALUES.has(error?.mutationState)
        ? error.mutationState
        : SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN;
    }

    const classified = await this.classifyExclusivePublication(
      root,
      targetRelativePath,
      stagedRelativePath,
      stagedEvidence,
      safeFilesystem,
    );
    if (classified === "applied"
      && (mutationState === SAFE_FILESYSTEM_MUTATION_STATES.APPLIED
        || mutationState === SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN)) {
      await this.syncDirectory(root, path.posix.dirname(targetRelativePath), safeFilesystem);
      const published = await this.observeFile(root, targetRelativePath, safeFilesystem);
      if (!sameEvidence(recordEvidence(published), recordEvidence(stagedEvidence))) {
        throw new SafeTransactionMetadataError(
          "TRANSACTION_PUBLICATION_UNRESOLVED",
          "Transaction-record publication could not be proven.",
          { transactionId: validated.transactionId, mutationState: "unknown", durability: "unknown" },
        );
      }
      return Object.freeze({ record: validated, relativePath: targetRelativePath });
    }

    if (classified === "not_applied") {
      const target = await this.observeFile(root, targetRelativePath, safeFilesystem);
      throw new SafeTransactionMetadataError(
        target ? "TRANSACTION_COLLISION" : "TRANSACTION_PUBLICATION_FAILED",
        target
          ? "An existing transaction record was preserved."
          : "The transaction record was not published.",
        {
          transactionId: validated.transactionId,
          mutationState: "not_applied",
          durability: "not_attempted",
          stagedRelativePath,
        },
      );
    }

    throw new SafeTransactionMetadataError(
      "TRANSACTION_PUBLICATION_UNRESOLVED",
      "Transaction-record publication remains unresolved.",
      {
        transactionId: validated.transactionId,
        mutationState: "unknown",
        durability: "unknown",
        stagedRelativePath,
      },
    );
  }

  async publishRecord({ storageRoot, record }) {
    const root = await this.requireStorageRoot(storageRoot);
    const safeFilesystem = await this.safeFilesystem(root);
    const validated = createTransactionRecord(record);
    await this.ensureLayout(root, safeFilesystem, validated.transactionId);
    return this.publishRecordLocked(root, validated, safeFilesystem);
  }

  async observeManifest(root, safeFilesystem) {
    const observation = await this.observeFile(root, MANIFEST_RELATIVE_PATH, safeFilesystem);
    if (!observation) return null;
    let manifest;
    try {
      manifest = JSON.parse(observation.bytes.toString("utf8"));
      validateManifestForPublication(manifest);
    } catch {
      throw new SafeTransactionMetadataError(
        "UNEXPECTED_MANIFEST",
        "The existing manifest is malformed or unsupported.",
      );
    }
    return Object.freeze({ ...observation, manifest });
  }

  async classifyManifest(record, root, safeFilesystem) {
    const [active, captured] = await Promise.all([
      this.observeFile(root, record.paths.manifestRelativePath, safeFilesystem),
      this.observeFile(root, record.paths.candidateRelativePath, safeFilesystem),
    ]);
    const activeIsCandidate = sameEvidence(recordEvidence(active), record.candidateEvidence);
    const capturedIsCandidate = sameEvidence(recordEvidence(captured), record.candidateEvidence);

    if (record.operation === "manifest_create") {
      if (activeIsCandidate && captured === null) return "applied";
      if (capturedIsCandidate && !activeIsCandidate) return "not_applied";
      return "unknown";
    }

    const activeIsPrior = sameEvidence(recordEvidence(active), record.expectedPriorEvidence);
    const capturedIsPrior = sameEvidence(recordEvidence(captured), record.expectedPriorEvidence);
    if (activeIsCandidate && capturedIsPrior) return "applied";
    if (activeIsPrior && capturedIsCandidate) return "not_applied";
    return "unknown";
  }

  async verifyAppliedManifest(record, root, safeFilesystem) {
    await this.checkpoint("during_manifest_verification", Object.freeze({
      transactionId: record.transactionId,
    }));
    if (await this.classifyManifest(record, root, safeFilesystem) !== "applied") return false;
    const active = await this.observeManifest(root, safeFilesystem);
    return sameEvidence(recordEvidence(active), record.candidateEvidence);
  }

  async finalizeManifestOutcome(root, record, reported, safeFilesystem) {
    const classified = await this.classifyManifest(record, root, safeFilesystem);
    let outcomeRecord;

    if (reported.mutationState === SAFE_FILESYSTEM_MUTATION_STATES.APPLIED) {
      outcomeRecord = nextRecord(
        record,
        TRANSACTION_PHASES.MUTATION_APPLIED,
        SAFE_FILESYSTEM_MUTATION_STATES.APPLIED,
        reported.durability,
      );
    } else if (reported.mutationState === SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED) {
      outcomeRecord = nextRecord(
        record,
        TRANSACTION_PHASES.MUTATION_NOT_APPLIED,
        SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED,
        SAFE_FILESYSTEM_DURABILITY_STATES.NOT_ATTEMPTED,
      );
    } else if (classified === "applied") {
      outcomeRecord = nextRecord(
        record,
        TRANSACTION_PHASES.MUTATION_APPLIED,
        SAFE_FILESYSTEM_MUTATION_STATES.APPLIED,
        SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
      );
    } else if (classified === "not_applied") {
      outcomeRecord = nextRecord(
        record,
        TRANSACTION_PHASES.MUTATION_NOT_APPLIED,
        SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED,
        SAFE_FILESYSTEM_DURABILITY_STATES.NOT_ATTEMPTED,
      );
    } else {
      outcomeRecord = nextRecord(
        record,
        TRANSACTION_PHASES.MUTATION_UNKNOWN,
        SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN,
        SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
      );
    }

    await this.publishRecordLocked(root, outcomeRecord, safeFilesystem);

    if (outcomeRecord.phase === TRANSACTION_PHASES.MUTATION_NOT_APPLIED) {
      return Object.freeze({
        status: "not_applied",
        transactionId: record.transactionId,
        mutationState: "not_applied",
        durability: "not_attempted",
        candidateRelativePath: record.paths.candidateRelativePath,
      });
    }
    if (outcomeRecord.phase === TRANSACTION_PHASES.MUTATION_UNKNOWN
      || classified !== "applied"
      || !await this.verifyAppliedManifest(outcomeRecord, root, safeFilesystem)) {
      return Object.freeze({
        status: "unresolved",
        transactionId: record.transactionId,
        mutationState: outcomeRecord.mutationState,
        durability: outcomeRecord.durability,
        candidateRelativePath: record.paths.candidateRelativePath,
      });
    }

    const advanced = nextRecord(
      outcomeRecord,
      TRANSACTION_PHASES.MANIFEST_ADVANCED,
      SAFE_FILESYSTEM_MUTATION_STATES.APPLIED,
      outcomeRecord.durability,
    );
    await this.publishRecordLocked(root, advanced, safeFilesystem);
    return Object.freeze({
      status: "applied",
      transactionId: record.transactionId,
      mutationState: "applied",
      durability: outcomeRecord.durability,
      capturedRelativePath: record.operation === "manifest_replace"
        ? record.paths.candidateRelativePath
        : null,
      reconciled: reported.mutationState === SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN,
    });
  }

  async publishManifest(input) {
    const transactionId = requireSafeComponent(
      input.transactionId || this.randomId(),
      "transactionId",
    );
    const projectId = requireIdentityString(input.projectId, "projectId");
    const pageId = requireIdentityString(input.pageId ?? null, "pageId", true);
    const ownershipGeneration = requireIdentityString(
      input.ownershipGeneration ?? null,
      "ownershipGeneration",
      true,
    );
    const manifest = validateManifestForPublication(input.manifest);
    // Explicit bytes support byte-exact metadata restore, including legacy
    // whitespace. They must describe the already validated manifest; this does
    // not grant publication authority to arbitrary snapshot bytes.
    const serializedManifest = input.manifestBytes === undefined
      ? serializeJson(manifest) : Buffer.from(input.manifestBytes);
    try {
      const parsed = validateManifestForPublication(JSON.parse(serializedManifest.toString("utf8")));
      if (JSON.stringify(parsed) !== JSON.stringify(manifest)) throw new Error("mismatch");
    } catch {
      throw new SafeTransactionMetadataError("INVALID_MANIFEST", "Restore bytes do not match the manifest.");
    }
    const root = await this.requireStorageRoot(input.storageRoot);
    const safeFilesystem = await this.safeFilesystem(root);
    await this.ensureLayout(root, safeFilesystem, transactionId);

    const candidateRelativePath = `${QUARANTINE_DIRECTORY}/${transactionId}-manifest.json`;
    const candidate = await this.writeExclusiveSynced(
      root,
      candidateRelativePath,
      serializedManifest,
      safeFilesystem,
    );
    const prior = await this.observeManifest(root, safeFilesystem);
    const operation = prior ? "manifest_replace" : "manifest_create";
    const prepared = createTransactionRecord({
      schemaVersion: TRANSACTION_SCHEMA_VERSION,
      transactionId,
      recordSequence: 1,
      operation,
      projectId,
      pageId,
      ownershipGeneration,
      paths: {
        manifestRelativePath: MANIFEST_RELATIVE_PATH,
        candidateRelativePath,
      },
      expectedPriorEvidence: recordEvidence(prior),
      candidateEvidence: recordEvidence(candidate),
      phase: TRANSACTION_PHASES.PREPARED,
      mutationState: SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED,
      durability: SAFE_FILESYSTEM_DURABILITY_STATES.NOT_ATTEMPTED,
    });
    await this.publishRecordLocked(root, prepared, safeFilesystem);
    await this.checkpoint("after_transaction_intent_publication", Object.freeze({ transactionId }));

    const current = await this.observeManifest(root, safeFilesystem);
    if ((prior === null && current !== null)
      || (prior !== null && !sameEvidence(recordEvidence(current), recordEvidence(prior)))) {
      return this.finalizeManifestOutcome(root, prepared, {
        mutationState: SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED,
        durability: SAFE_FILESYSTEM_DURABILITY_STATES.NOT_ATTEMPTED,
      }, safeFilesystem);
    }

    await this.checkpoint("before_manifest_mutation", Object.freeze({ transactionId }));
    let reported;
    try {
      const result = operation === "manifest_create"
        ? await safeFilesystem.publishExclusive(candidateRelativePath, MANIFEST_RELATIVE_PATH)
        : await safeFilesystem.exchangeEntries(candidateRelativePath, MANIFEST_RELATIVE_PATH);
      reported = {
        mutationState: result.mutationState,
        durability: result.durability,
      };
    } catch (error) {
      reported = {
        mutationState: MUTATION_VALUES.has(error?.mutationState)
          ? error.mutationState
          : SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN,
        durability: DURABILITY_VALUES.has(error?.durability)
          ? error.durability
          : SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
      };
    }

    await this.checkpoint("after_manifest_mutation", Object.freeze({
      transactionId,
      mutationState: reported.mutationState,
    }));
    if (reported.mutationState === SAFE_FILESYSTEM_MUTATION_STATES.APPLIED) {
      await this.checkpoint("after_native_applied_before_record", Object.freeze({ transactionId }));
    }

    return this.finalizeManifestOutcome(root, prepared, reported, safeFilesystem);
  }

  async readTransactionRecords(root, transactionId, safeFilesystem) {
    return withJournalRead(root, this.transactionDirectory(transactionId), safeFilesystem,
      () => this.readTransactionRecordsUncached(root, transactionId, safeFilesystem));
  }

  async readTransactionRecordsUncached(root, transactionId, safeFilesystem) {
    const directory = this.transactionDirectory(transactionId);
    const names = await this.fs.readdir(this.absolutePath(root, directory));
    const records = [];
    for (const name of names.sort()) {
      if (name.startsWith(".stage-")) continue;
      const match = /^(\d{4})-([a-z_]+)\.json$/.exec(name);
      if (!match) {
        throw new SafeTransactionMetadataError(
          "INVALID_TRANSACTION",
          "The transaction directory contains unexpected metadata.",
          { transactionId },
        );
      }
      const observation = await this.observeFile(root, `${directory}/${name}`, safeFilesystem);
      let record;
      try {
        record = createTransactionRecord(JSON.parse(observation.bytes.toString("utf8")));
      } catch {
        throw new SafeTransactionMetadataError(
          "INVALID_TRANSACTION",
          "A persisted transaction record is malformed or unsupported.",
          { transactionId },
        );
      }
      if (record.transactionId !== transactionId
        || record.recordSequence !== Number(match[1])
        || record.phase !== match[2]) {
        throw new SafeTransactionMetadataError(
          "INVALID_TRANSACTION",
          "A persisted transaction filename does not match its record.",
          { transactionId },
        );
      }
      records.push(record);
    }
    if (records.length === 0) return records;
    if (records[0].recordSequence !== 1
      || records[0].phase !== TRANSACTION_PHASES.PREPARED) {
      throw new SafeTransactionMetadataError(
        "INVALID_TRANSACTION",
        "The transaction does not begin with a prepared record.",
        { transactionId },
      );
    }
    for (let index = 1; index < records.length; index += 1) {
      if (!transitionAllowed(records[index - 1], records[index])) {
        throw new SafeTransactionMetadataError(
          "INVALID_TRANSACTION",
          "The transaction record sequence is invalid.",
          { transactionId },
        );
      }
    }
    return records;
  }

  async reconstruct({ storageRoot }) {
    const root = await this.requireStorageRoot(storageRoot);
    const safeFilesystem = await this.safeFilesystem(root);
    await this.ensureLayout(root, safeFilesystem);
    const names = (await this.fs.readdir(this.absolutePath(root, TRANSACTIONS_DIRECTORY))).sort();
    const transactions = [];
    for (const transactionId of names) {
      requireSafeComponent(transactionId, "transactionId");
      const inspected = await safeFilesystem.inspectEntry(
        `${TRANSACTIONS_DIRECTORY}/${transactionId}`,
      );
      if (!inspected.exists || inspected.type !== "directory") {
        throw new SafeTransactionMetadataError(
          "INVALID_TRANSACTION",
          "A transaction container is unsafe.",
          { transactionId },
        );
      }
      const records = await this.readTransactionRecords(root, transactionId, safeFilesystem);
      if (records.length > 0) {
        transactions.push(Object.freeze({
          transactionId,
          latestRecord: records[records.length - 1],
        }));
      }
    }
    return Object.freeze(transactions);
  }

  async recoverRecord(root, latest, safeFilesystem) {
    if (latest.phase === TRANSACTION_PHASES.MANIFEST_ADVANCED) {
      return Object.freeze({ status: "complete", transactionId: latest.transactionId });
    }
    if (latest.phase === TRANSACTION_PHASES.MUTATION_NOT_APPLIED) {
      return Object.freeze({ status: "not_applied", transactionId: latest.transactionId });
    }

    const classified = await this.classifyManifest(latest, root, safeFilesystem);
    if (classified === "unknown") {
      if (latest.phase === TRANSACTION_PHASES.PREPARED) {
        const unknown = nextRecord(
          latest,
          TRANSACTION_PHASES.MUTATION_UNKNOWN,
          SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN,
          SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
        );
        await this.publishRecordLocked(root, unknown, safeFilesystem);
      }
      return Object.freeze({ status: "unresolved", transactionId: latest.transactionId });
    }
    if (classified === "not_applied") {
      if (latest.phase === TRANSACTION_PHASES.MUTATION_APPLIED) {
        return Object.freeze({ status: "unresolved", transactionId: latest.transactionId });
      }
      const notApplied = nextRecord(
        latest,
        TRANSACTION_PHASES.MUTATION_NOT_APPLIED,
        SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED,
        SAFE_FILESYSTEM_DURABILITY_STATES.NOT_ATTEMPTED,
      );
      await this.publishRecordLocked(root, notApplied, safeFilesystem);
      return Object.freeze({ status: "not_applied", transactionId: latest.transactionId });
    }

    let applied = latest;
    if (latest.phase !== TRANSACTION_PHASES.MUTATION_APPLIED) {
      applied = nextRecord(
        latest,
        TRANSACTION_PHASES.MUTATION_APPLIED,
        SAFE_FILESYSTEM_MUTATION_STATES.APPLIED,
        SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
      );
      await this.publishRecordLocked(root, applied, safeFilesystem);
    }
    if (!await this.verifyAppliedManifest(applied, root, safeFilesystem)) {
      return Object.freeze({ status: "unresolved", transactionId: latest.transactionId });
    }
    const advanced = nextRecord(
      applied,
      TRANSACTION_PHASES.MANIFEST_ADVANCED,
      SAFE_FILESYSTEM_MUTATION_STATES.APPLIED,
      applied.durability,
    );
    await this.publishRecordLocked(root, advanced, safeFilesystem);
    return Object.freeze({ status: "recovered", transactionId: latest.transactionId });
  }

  async recover({ storageRoot }) {
    const root = await this.requireStorageRoot(storageRoot);
    const safeFilesystem = await this.safeFilesystem(root);
    const reconstructed = await this.reconstruct({ storageRoot: root });
    const results = [];
    for (const transaction of reconstructed) {
      results.push(await this.recoverRecord(root, transaction.latestRecord, safeFilesystem));
    }
    return Object.freeze(results);
  }
}

module.exports = {
  MANIFEST_RELATIVE_PATH,
  QUARANTINE_DIRECTORY,
  SafeTransactionMetadataError,
  SafeTransactionMetadataStore,
  TRANSACTIONS_DIRECTORY,
  TRANSACTION_PHASES,
  TRANSACTION_SCHEMA_VERSION,
  createTransactionRecord,
  requireStorageRelativePath,
};
