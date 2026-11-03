const { withJournalRead } = require("./journal-read-cache.cjs");
const { createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

const {
  SAFE_FILESYSTEM_DURABILITY_STATES,
  SAFE_FILESYSTEM_MUTATION_STATES,
  validateSafeFilesystemRelativePath,
} = require("../../platform-macos/src/safe-filesystem.cjs");
const {
  QUARANTINE_DIRECTORY,
  SafeTransactionMetadataStore,
} = require("./safe-transaction-metadata.cjs");
const { validateManifest } = require("./safe-page-commit.cjs");

const MANAGED_MUTATIONS_DIRECTORY = ".docnest/managed-mutations";
const SCHEMA_VERSION = 1;
const HASH_PATTERN = /^[a-f0-9]{64}$/;
const COMPONENT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const PHASES = Object.freeze({
  PREPARED: "prepared",
  MUTATION_STARTED: "mutation_started",
  MUTATION_NOT_APPLIED: "mutation_not_applied",
  MUTATION_APPLIED: "mutation_applied",
  MUTATION_UNKNOWN: "mutation_unknown",
  MANIFEST_UNRESOLVED: "manifest_unresolved",
  MANIFEST_ADVANCED: "manifest_advanced",
});
const PHASE_VALUES = new Set(Object.values(PHASES));
const MUTATION_VALUES = new Set(Object.values(SAFE_FILESYSTEM_MUTATION_STATES));
const DURABILITY_VALUES = new Set(Object.values(SAFE_FILESYSTEM_DURABILITY_STATES));
const EVIDENCE_KEYS = new Set(["sha256", "identity"]);
const IDENTITY_KEYS = new Set(["type", "device", "inode", "size"]);
const PARTICIPANT_KEYS = new Set([
  "kind",
  "referenceId",
  "sourceRelativePath",
  "destinationRelativePath",
  "expectedSourceEvidence",
]);
const RECORD_KEYS = new Set([
  "schemaVersion",
  "transactionId",
  "recordSequence",
  "operation",
  "projectId",
  "pageId",
  "ownershipGeneration",
  "manifestTransactionId",
  "participants",
  "expectedPriorManifestEvidence",
  "nextManifestSha256",
  "previousEntry",
  "nextEntry",
  "authority",
  "completedCount",
  "activeParticipantIndex",
  "phase",
  "mutationState",
  "durability",
]);

class SafeManagedMutationError extends Error {
  constructor(code, message, options = {}) {
    super(message, options);
    this.name = "SafeManagedMutationError";
    this.code = code;
    for (const key of ["transactionId", "mutationState", "durability"]) {
      if (options[key] !== undefined) this[key] = options[key];
    }
  }
}

function exactKeys(value, keys) {
  return value !== null
    && typeof value === "object"
    && !Array.isArray(value)
    && Object.keys(value).length === keys.size
    && Object.keys(value).every((key) => keys.has(key));
}

function requireComponent(value, name) {
  if (typeof value !== "string" || !COMPONENT_PATTERN.test(value)) {
    throw new SafeManagedMutationError("INVALID_TRANSACTION", `${name} is invalid.`);
  }
  return value;
}

function requireIdentity(value, name) {
  if (typeof value !== "string" || !value || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new SafeManagedMutationError("INVALID_TRANSACTION", `${name} is invalid.`);
  }
  return value;
}

function requirePath(value, internal = false) {
  let canonical;
  try {
    canonical = validateSafeFilesystemRelativePath(value);
  } catch {
    throw new SafeManagedMutationError("INVALID_PATH", "A managed mutation path is not canonical.");
  }
  if (!internal && canonical.startsWith(".docnest/")) {
    throw new SafeManagedMutationError("INVALID_PATH", "A managed content path is reserved.");
  }
  return canonical;
}

function validateEvidence(value) {
  if (!exactKeys(value, EVIDENCE_KEYS) || !HASH_PATTERN.test(value.sha256 || "")
    || !exactKeys(value.identity, IDENTITY_KEYS)
    || value.identity.type !== "file"
    || !["device", "inode", "size"].every((key) => /^\d+$/.test(value.identity[key]))) {
    throw new SafeManagedMutationError("INVALID_TRANSACTION", "Object evidence is invalid.");
  }
  return Object.freeze({ sha256: value.sha256, identity: Object.freeze({ ...value.identity }) });
}

function evidence(observation) {
  if (!observation) return null;
  return Object.freeze({
    sha256: observation.sha256,
    identity: Object.freeze({ ...observation.identity }),
  });
}

function sameEvidence(left, right) {
  return left !== null && right !== null
    && left.sha256 === right.sha256
    && left.identity.type === right.identity.type
    && left.identity.device === right.identity.device
    && left.identity.inode === right.identity.inode
    && left.identity.size === right.identity.size;
}

function serializeJson(value) {
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function entriesEqual(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function findEntry(manifest, projectId, pageId) {
  return manifest.pages.find((entry) => entry.projectId === projectId && entry.pageId === pageId)
    || null;
}

function validateEntry(entry) {
  validateManifest({ version: 1, pages: [entry] });
  return Object.freeze(JSON.parse(JSON.stringify(entry)));
}

function validateAuthority(value, operation) {
  if (operation === "relocation") {
    if (value !== null) throw new SafeManagedMutationError("INVALID_TRANSACTION", "Relocation authority is invalid.");
    return null;
  }
  if (operation === "project_cleanup") {
    if (!exactKeys(value, new Set(["rootPageId"])) || typeof value.rootPageId !== "string" || !value.rootPageId) {
      throw new SafeManagedMutationError("INVALID_TRANSACTION", "Project cleanup authority is invalid.");
    }
    return Object.freeze({ ...value });
  }
  const keys = new Set(["rootPageId", "completedAt", "generation"]);
  if (!exactKeys(value, keys)
    || typeof value.rootPageId !== "string" || !value.rootPageId
    || typeof value.completedAt !== "string" || !value.completedAt
    || !Number.isInteger(value.generation) || value.generation <= 0) {
    throw new SafeManagedMutationError("INVALID_TRANSACTION", "Removal authority is invalid.");
  }
  return Object.freeze({ ...value });
}

function validateParticipant(input, operation, transactionId, index) {
  if (!exactKeys(input, PARTICIPANT_KEYS)
    || !["page", "asset"].includes(input.kind)
    || (input.kind === "page" ? input.referenceId !== null : typeof input.referenceId !== "string")) {
    throw new SafeManagedMutationError("INVALID_TRANSACTION", "A managed mutation participant is invalid.");
  }
  const sourceRelativePath = requirePath(input.sourceRelativePath);
  const destinationRelativePath = requirePath(
    input.destinationRelativePath,
    operation !== "relocation",
  );
  if (sourceRelativePath === destinationRelativePath) {
    throw new SafeManagedMutationError("INVALID_TRANSACTION", "A managed mutation cannot move onto itself.");
  }
  if (operation !== "relocation") {
    const expectedPrefix = `${operation === "authoritative_removal" ? ".docnest/archive" : QUARANTINE_DIRECTORY}/${transactionId}-${String(index)
      .padStart(4, "0")}-`;
    if (!destinationRelativePath.startsWith(expectedPrefix)) {
      throw new SafeManagedMutationError("INVALID_TRANSACTION", "A removal capture path is unauthorized.");
    }
  }
  return Object.freeze({
    kind: input.kind,
    referenceId: input.referenceId,
    sourceRelativePath,
    destinationRelativePath,
    expectedSourceEvidence: validateEvidence(input.expectedSourceEvidence),
  });
}

function validatePhaseState(record) {
  if (!PHASE_VALUES.has(record.phase)
    || !MUTATION_VALUES.has(record.mutationState)
    || !DURABILITY_VALUES.has(record.durability)) return false;
  if (record.phase === PHASES.PREPARED) {
    return [SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED, SAFE_FILESYSTEM_MUTATION_STATES.APPLIED]
      .includes(record.mutationState);
  }
  if (record.phase === PHASES.MUTATION_STARTED
    || record.phase === PHASES.MUTATION_UNKNOWN) {
    return record.mutationState === SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN
      && record.durability === SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN;
  }
  if (record.phase === PHASES.MUTATION_NOT_APPLIED) {
    return record.mutationState === SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED
      && record.durability === SAFE_FILESYSTEM_DURABILITY_STATES.NOT_ATTEMPTED;
  }
  return record.mutationState === SAFE_FILESYSTEM_MUTATION_STATES.APPLIED
    && [SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN, SAFE_FILESYSTEM_DURABILITY_STATES.FAILED]
      .includes(record.durability);
}

function validateRecord(input) {
  if (!exactKeys(input, RECORD_KEYS)
    || input.schemaVersion !== SCHEMA_VERSION
    || !Number.isInteger(input.recordSequence) || input.recordSequence < 1
    || !["relocation", "managed_removal", "authoritative_removal", "project_cleanup"].includes(input.operation)
    || !Array.isArray(input.participants)
    || !HASH_PATTERN.test(input.nextManifestSha256 || "")
    || !Number.isInteger(input.completedCount) || input.completedCount < 0) {
    throw new SafeManagedMutationError("INVALID_TRANSACTION", "A managed mutation record is invalid.");
  }
  const transactionId = requireComponent(input.transactionId, "transactionId");
  const participants = input.participants.map((participant, index) =>
    validateParticipant(participant, input.operation, transactionId, index));
  if (input.completedCount > participants.length
    || new Set(participants.flatMap((item) => [item.sourceRelativePath, item.destinationRelativePath])).size
      !== participants.length * 2) {
    throw new SafeManagedMutationError("INVALID_TRANSACTION", "Managed mutation paths are invalid.");
  }
  const active = input.activeParticipantIndex;
  if (active !== null && (!Number.isInteger(active)
    || active !== input.completedCount || active >= participants.length)) {
    throw new SafeManagedMutationError("INVALID_TRANSACTION", "Managed mutation progress is invalid.");
  }
  const previousEntry = validateEntry(input.previousEntry);
  if (input.operation === "authoritative_removal") {
    const expected = [{ kind: "page", referenceId: null, sourceRelativePath: previousEntry.targetRelativePath },
      ...(previousEntry.assets || []).map((asset) => ({ kind: "asset", referenceId: asset.referenceId, sourceRelativePath: asset.targetRelativePath }))];
    if (participants.length !== expected.length || expected.some((file) => !participants.some((participant) =>
      participant.kind === file.kind && participant.referenceId === file.referenceId
        && participant.sourceRelativePath === file.sourceRelativePath))) {
      throw new SafeManagedMutationError("INVALID_TRANSACTION", "Archive participants do not cover owned output.");
    }
  }
  const nextEntry = input.operation === "relocation" ? validateEntry(input.nextEntry) : null;
  if ((input.operation !== "relocation" && input.nextEntry !== null)
    || previousEntry.projectId !== input.projectId
    || previousEntry.pageId !== input.pageId
    || previousEntry.ownershipId !== input.ownershipGeneration
    || (nextEntry && (nextEntry.projectId !== input.projectId
      || nextEntry.pageId !== input.pageId
      || nextEntry.ownershipId !== input.ownershipGeneration))) {
    throw new SafeManagedMutationError("INVALID_TRANSACTION", "Managed ownership evidence is invalid.");
  }
  const record = {
    schemaVersion: SCHEMA_VERSION,
    transactionId,
    recordSequence: input.recordSequence,
    operation: input.operation,
    projectId: requireIdentity(input.projectId, "projectId"),
    pageId: requireIdentity(input.pageId, "pageId"),
    ownershipGeneration: requireIdentity(input.ownershipGeneration, "ownershipGeneration"),
    manifestTransactionId: requireComponent(input.manifestTransactionId, "manifestTransactionId"),
    participants: Object.freeze(participants),
    expectedPriorManifestEvidence: validateEvidence(input.expectedPriorManifestEvidence),
    nextManifestSha256: input.nextManifestSha256,
    previousEntry,
    nextEntry,
    authority: validateAuthority(input.authority, input.operation),
    completedCount: input.completedCount,
    activeParticipantIndex: active,
    phase: input.phase,
    mutationState: input.mutationState,
    durability: input.durability,
  };
  if (!validatePhaseState(record)
    || (record.phase === PHASES.MUTATION_STARTED && active === null)
    || (![PHASES.MUTATION_STARTED, PHASES.MUTATION_UNKNOWN, PHASES.MUTATION_NOT_APPLIED].includes(record.phase)
      && active !== null)
    || ([PHASES.MUTATION_APPLIED, PHASES.MANIFEST_UNRESOLVED, PHASES.MANIFEST_ADVANCED]
      .includes(record.phase) && record.completedCount !== participants.length)) {
    throw new SafeManagedMutationError("INVALID_TRANSACTION", "Managed mutation phase evidence is invalid.");
  }
  return Object.freeze(record);
}

function immutableFields(record) {
  const { recordSequence, completedCount, activeParticipantIndex, phase, mutationState, durability, ...rest } = record;
  return JSON.stringify(rest);
}

function transitionAllowed(previous, next) {
  if (next.recordSequence !== previous.recordSequence + 1
    || immutableFields(previous) !== immutableFields(next)) return false;
  if (previous.phase === PHASES.MUTATION_NOT_APPLIED && previous.operation === "authoritative_removal") {
    return next.phase === PHASES.PREPARED && next.completedCount === previous.completedCount
      && next.activeParticipantIndex === null;
  }
  if ([PHASES.MUTATION_NOT_APPLIED, PHASES.MANIFEST_ADVANCED].includes(previous.phase)) return false;
  if (previous.phase === PHASES.MUTATION_STARTED || previous.phase === PHASES.MUTATION_UNKNOWN) {
    if ([PHASES.MUTATION_NOT_APPLIED, PHASES.MUTATION_UNKNOWN].includes(next.phase)) {
      return next.completedCount === previous.completedCount
        && next.activeParticipantIndex === previous.activeParticipantIndex;
    }
    return next.phase === PHASES.PREPARED
      && next.completedCount === previous.completedCount + 1
      && next.activeParticipantIndex === null;
  }
  if (previous.phase === PHASES.PREPARED) {
    if (previous.completedCount === previous.participants.length) {
      return next.phase === PHASES.MUTATION_APPLIED;
    }
    return next.phase === PHASES.MUTATION_STARTED
      && next.completedCount === previous.completedCount
      && next.activeParticipantIndex === previous.completedCount;
  }
  if (previous.phase === PHASES.MUTATION_APPLIED
    || previous.phase === PHASES.MANIFEST_UNRESOLVED) {
    return [PHASES.MANIFEST_UNRESOLVED, PHASES.MANIFEST_ADVANCED].includes(next.phase);
  }
  return false;
}

function nextRecord(record, changes) {
  return validateRecord({ ...record, ...changes, recordSequence: record.recordSequence + 1 });
}

class SafeManagedMutationCommitter {
  constructor(options = {}) {
    this.fs = options.fileSystem || fs;
    this.randomId = options.randomId || randomUUID;
    this.checkpoint = options.checkpoint || (async () => {});
    if (typeof options.safeFilesystemFactory !== "function") {
      throw new TypeError("A SafeFilesystem factory is required.");
    }
    this.safeFilesystemFactory = options.safeFilesystemFactory;
    this.metadata = options.transactionMetadataStore || new SafeTransactionMetadataStore({
      fileSystem: this.fs,
      randomId: this.randomId,
      safeFilesystemFactory: this.safeFilesystemFactory,
      ...(options.manifestCheckpoint ? { checkpoint: options.manifestCheckpoint } : {}),
    });
  }

  async safeFilesystem(root) {
    const safeFilesystem = await this.safeFilesystemFactory(root);
    if (!safeFilesystem
      || typeof safeFilesystem.inspectEntry !== "function"
      || typeof safeFilesystem.publishExclusive !== "function"
      || typeof safeFilesystem.exchangeEntries !== "function"
      || typeof safeFilesystem.moveExclusive !== "function") {
      throw new TypeError("A complete SafeFilesystem implementation is required.");
    }
    return safeFilesystem;
  }

  transactionDirectory(transactionId) {
    return `${MANAGED_MUTATIONS_DIRECTORY}/${requireComponent(transactionId, "transactionId")}`;
  }

  recordPath(record) {
    return `${this.transactionDirectory(record.transactionId)}/${String(record.recordSequence)
      .padStart(4, "0")}-${record.phase}.json`;
  }

  async ensureLayout(root, safeFilesystem, transactionId = null) {
    await this.metadata.ensureLayout(root, safeFilesystem);
    await this.metadata.ensureDirectory(root, MANAGED_MUTATIONS_DIRECTORY, safeFilesystem);
    if (transactionId) {
      await this.metadata.ensureDirectory(root, this.transactionDirectory(transactionId), safeFilesystem);
    }
  }

  async publishRecord(root, input, safeFilesystem) {
    const record = validateRecord(input);
    await this.ensureLayout(root, safeFilesystem, record.transactionId);
    const target = this.recordPath(record);
    const stage = `${this.transactionDirectory(record.transactionId)}/.stage-${String(
      record.recordSequence,
    ).padStart(4, "0")}-${requireComponent(this.randomId(), "record stage identity")}.json`;
    const staged = await this.metadata.writeExclusiveSynced(
      root,
      stage,
      serializeJson(record),
      safeFilesystem,
    );
    let reported = SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN;
    try {
      reported = (await safeFilesystem.publishExclusive(stage, target)).mutationState;
    } catch (error) {
      if (MUTATION_VALUES.has(error?.mutationState)) reported = error.mutationState;
    }
    const [published, remaining] = await Promise.all([
      this.metadata.observeFile(root, target, safeFilesystem),
      this.metadata.observeFile(root, stage, safeFilesystem),
    ]);
    if (sameEvidence(evidence(published), evidence(staged))
      && remaining === null
      && reported !== SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED) {
      await this.metadata.syncDirectory(root, path.posix.dirname(target), safeFilesystem);
      return record;
    }
    throw new SafeManagedMutationError(
      "TRANSACTION_PUBLICATION_UNRESOLVED",
      "Managed mutation intent publication could not be proven.",
      { transactionId: record.transactionId, mutationState: "unknown", durability: "unknown" },
    );
  }

  async readTransaction(root, transactionId, safeFilesystem) {
    return withJournalRead(root, this.transactionDirectory(transactionId), safeFilesystem,
      () => this.readTransactionUncached(root, transactionId, safeFilesystem));
  }

  async readTransactionUncached(root, transactionId, safeFilesystem) {
    const directory = this.transactionDirectory(transactionId);
    const names = (await this.fs.readdir(this.metadata.absolutePath(root, directory))).sort();
    const records = [];
    for (const name of names) {
      if (name.startsWith(".stage-")) continue;
      const match = /^(\d{4})-([a-z_]+)\.json$/.exec(name);
      if (!match) throw new SafeManagedMutationError("INVALID_TRANSACTION", "Unexpected transaction metadata.");
      const observed = await this.metadata.observeFile(root, `${directory}/${name}`, safeFilesystem);
      let record;
      try {
        record = validateRecord(JSON.parse(observed.bytes.toString("utf8")));
      } catch (error) {
        if (error instanceof SafeManagedMutationError) throw error;
        throw new SafeManagedMutationError("INVALID_TRANSACTION", "Malformed transaction metadata.");
      }
      if (record.transactionId !== transactionId
        || record.recordSequence !== Number(match[1]) || record.phase !== match[2]) {
        throw new SafeManagedMutationError("INVALID_TRANSACTION", "Transaction filename mismatch.");
      }
      records.push(record);
    }
    if (records.length === 0 || records[0].recordSequence !== 1 || records[0].phase !== PHASES.PREPARED) {
      throw new SafeManagedMutationError("INVALID_TRANSACTION", "Transaction has no prepared record.");
    }
    for (let index = 1; index < records.length; index += 1) {
      if (!transitionAllowed(records[index - 1], records[index])) {
        throw new SafeManagedMutationError("INVALID_TRANSACTION", "Transaction history is invalid.");
      }
    }
    return Object.freeze({ transactionId, latestRecord: records.at(-1) });
  }

  async reconstruct(root, safeFilesystem) {
    await this.ensureLayout(root, safeFilesystem);
    const names = (await this.fs.readdir(this.metadata.absolutePath(root, MANAGED_MUTATIONS_DIRECTORY))).sort();
    const transactions = [];
    for (const name of names) {
      requireComponent(name, "transactionId");
      const inspected = await safeFilesystem.inspectEntry(this.transactionDirectory(name));
      if (!inspected.exists || inspected.type !== "directory") {
        throw new SafeManagedMutationError("INVALID_TRANSACTION", "A transaction container is unsafe.");
      }
      transactions.push(await this.readTransaction(root, name, safeFilesystem));
    }
    return transactions;
  }

  async classifyParticipant(participant, root, safeFilesystem) {
    const [source, destination] = await Promise.all([
      this.metadata.observeFile(root, participant.sourceRelativePath, safeFilesystem),
      this.metadata.observeFile(root, participant.destinationRelativePath, safeFilesystem),
    ]);
    const sourceMatches = sameEvidence(evidence(source), participant.expectedSourceEvidence);
    const destinationMatches = sameEvidence(evidence(destination), participant.expectedSourceEvidence);
    if (source === null && destinationMatches) return "applied";
    if (sourceMatches && destination === null) return "not_applied";
    return "unknown";
  }

  async priorManifestIsCurrent(record, root, safeFilesystem) {
    const manifest = await this.metadata.observeManifest(root, safeFilesystem);
    return sameEvidence(evidence(manifest), record.expectedPriorManifestEvidence);
  }

  buildNextManifest(record, current) {
    if (!entriesEqual(findEntry(current, record.projectId, record.pageId), record.previousEntry)) {
      throw new SafeManagedMutationError("STALE_AUTHORITY", "Managed ownership changed.");
    }
    if (record.operation === "relocation") {
      return {
        ...current,
        pages: [
          ...current.pages.filter((entry) => entry.projectId !== record.projectId || entry.pageId !== record.pageId),
          record.nextEntry,
        ],
      };
    }
    const project = (current.projects || []).find((item) => item.projectId === record.projectId);
    if (record.operation === "project_cleanup") {
      if (project && project.rootPageId !== record.authority.rootPageId) {
        throw new SafeManagedMutationError("STALE_AUTHORITY", "Project cleanup authority changed.");
      }
      return {
        ...current,
        pages: current.pages.filter((entry) => entry.projectId !== record.projectId || entry.pageId !== record.pageId),
        projects: (current.projects || []).map((item) => item.projectId === record.projectId
          ? { ...item, content: item.content.filter((page) => page.pageId !== record.pageId) }
          : item),
      };
    }
    if (!project
      || project.rootPageId !== record.authority.rootPageId
      || project.lastFullReconciliationAt !== record.authority.completedAt
      || project.fullReconciliationGeneration !== record.authority.generation
      || project.lastHierarchyDiscovery?.complete !== true
      || project.lastHierarchyDiscovery.completedAt !== record.authority.completedAt
      || project.authoritativeHierarchy.some((page) => page.pageId === record.pageId)) {
      throw new SafeManagedMutationError("STALE_AUTHORITY", "Removal authority changed.");
    }
    return {
      ...current,
      pages: current.pages.filter((entry) => entry.projectId !== record.projectId || entry.pageId !== record.pageId),
      projects: (current.projects || []).map((item) => item.projectId === record.projectId
        ? { ...item, content: item.content.filter((page) => page.pageId !== record.pageId) }
        : item),
    };
  }

  async manifestTransaction(record, root, safeFilesystem) {
    if (record.operation === "project_cleanup") {
      // Cleanup already recovered the complete journal under the project/run
      // locks. Revalidate this transaction's full chain, not all prior history.
      const directory = this.metadata.transactionDirectory(record.manifestTransactionId);
      const inspected = await safeFilesystem.inspectEntry(directory);
      if (!inspected.exists) return null;
      if (inspected.type !== "directory") {
        throw new SafeManagedMutationError("INVALID_TRANSACTION", "A transaction container is unsafe.");
      }
      const records = await this.metadata.readTransactionRecords(root, record.manifestTransactionId, safeFilesystem);
      return records.length > 0 ? { transactionId: record.manifestTransactionId, latestRecord: records.at(-1) } : null;
    }
    const all = await this.metadata.reconstruct({ storageRoot: root });
    return all.find((item) => item.transactionId === record.manifestTransactionId) || null;
  }

  async finalizeManifest(record, root, safeFilesystem) {
    for (const participant of record.participants) {
      if (await this.classifyParticipant(participant, root, safeFilesystem) !== "applied") {
        return this.markManifestUnresolved(record, root, safeFilesystem, "managed_state_changed");
      }
    }
    if (record.operation === "authoritative_removal") {
      await this.metadata.syncMutationDirectories(root, record.participants.flatMap((p) =>
        [p.sourceRelativePath, p.destinationRelativePath]), safeFilesystem);
    }
    let transaction = await this.manifestTransaction(record, root, safeFilesystem);
    if (!transaction) {
      const current = await this.metadata.observeManifest(root, safeFilesystem);
      if (!sameEvidence(evidence(current), record.expectedPriorManifestEvidence)) {
        return this.markManifestUnresolved(record, root, safeFilesystem, "manifest_authority_changed");
      }
      const nextManifest = this.buildNextManifest(record, current.manifest);
      validateManifest(nextManifest);
      if (sha256(serializeJson(nextManifest)) !== record.nextManifestSha256) {
        throw new SafeManagedMutationError("INVALID_TRANSACTION", "Next manifest evidence is invalid.");
      }
      await this.checkpoint("before_managed_manifest_publication", { transactionId: record.transactionId });
      const publication = await this.metadata.publishManifest({
        storageRoot: root,
        transactionId: record.manifestTransactionId,
        projectId: record.projectId,
        pageId: record.pageId,
        ownershipGeneration: record.ownershipGeneration,
        manifest: nextManifest,
      });
      if (publication.status !== "applied" || (record.operation === "authoritative_removal" && publication.durability === "failed")) {
        return this.markManifestUnresolved(record, root, safeFilesystem, "manifest_not_advanced");
      }
      transaction = await this.manifestTransaction(record, root, safeFilesystem);
    }
    const active = await this.metadata.observeManifest(root, safeFilesystem);
    if (!transaction || transaction.latestRecord.phase !== "manifest_advanced"
      || active?.sha256 !== record.nextManifestSha256) {
      return this.markManifestUnresolved(record, root, safeFilesystem, "manifest_not_advanced");
    }
    const advanced = nextRecord(record, {
      phase: PHASES.MANIFEST_ADVANCED,
      mutationState: SAFE_FILESYSTEM_MUTATION_STATES.APPLIED,
      activeParticipantIndex: null,
    });
    await this.publishRecord(root, advanced, safeFilesystem);
    return Object.freeze({
      status: record.operation !== "relocation" ? "removed" : "committed",
      operation: record.operation,
      projectId: record.projectId,
      pageId: record.pageId,
      filesRemoved: record.operation !== "relocation" ? record.participants.length : undefined,
      generatedHash: record.nextEntry?.generatedHash,
      transactionId: record.transactionId,
    });
  }

  async markManifestUnresolved(record, root, safeFilesystem, reason) {
    if (record.phase !== PHASES.MANIFEST_UNRESOLVED) {
      const unresolved = nextRecord(record, {
        phase: PHASES.MANIFEST_UNRESOLVED,
        mutationState: SAFE_FILESYSTEM_MUTATION_STATES.APPLIED,
        activeParticipantIndex: null,
      });
      await this.publishRecord(root, unresolved, safeFilesystem);
    }
    return Object.freeze({ status: "conflict", reason, transactionId: record.transactionId });
  }

  async terminalMutation(record, root, safeFilesystem, classified, reported) {
    if (classified === "not_applied"
      && reported.mutationState !== SAFE_FILESYSTEM_MUTATION_STATES.APPLIED) {
      const stopped = nextRecord(record, {
        phase: PHASES.MUTATION_NOT_APPLIED,
        mutationState: SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED,
        durability: SAFE_FILESYSTEM_DURABILITY_STATES.NOT_ATTEMPTED,
      });
      await this.publishRecord(root, stopped, safeFilesystem);
      return Object.freeze({
        status: "conflict",
        reason: "managed_mutation_not_applied",
        transactionId: record.transactionId,
      });
    }
    const unknown = record.phase === PHASES.MUTATION_UNKNOWN ? record : nextRecord(record, {
      phase: PHASES.MUTATION_UNKNOWN,
      mutationState: SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN,
      durability: SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
    });
    if (unknown !== record) await this.publishRecord(root, unknown, safeFilesystem);
    return Object.freeze({
      status: "conflict",
      reason: "ambiguous_managed_mutation",
      transactionId: record.transactionId,
    });
  }

  async continueMutation(record, root, safeFilesystem) {
    let current = record;
    for (let index = 0; index < current.completedCount; index += 1) {
      if (await this.classifyParticipant(current.participants[index], root, safeFilesystem) !== "applied") {
        return this.terminalMutation(current, root, safeFilesystem, "unknown", {
          mutationState: SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN,
          durability: SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
        });
      }
    }
    while (current.completedCount < current.participants.length) {
      if (!await this.priorManifestIsCurrent(current, root, safeFilesystem)) {
        return this.terminalMutation(current, root, safeFilesystem, "unknown", {
          mutationState: SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN,
          durability: SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
        });
      }
      const index = current.completedCount;
      const participant = current.participants[index];
      const initial = await this.classifyParticipant(participant, root, safeFilesystem);
      if (initial !== "not_applied") {
        return this.terminalMutation(current, root, safeFilesystem, initial, {
          mutationState: SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN,
          durability: SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
        });
      }
      const started = nextRecord(current, {
        phase: PHASES.MUTATION_STARTED,
        activeParticipantIndex: index,
        mutationState: SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN,
        durability: SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
      });
      await this.publishRecord(root, started, safeFilesystem);
      await this.checkpoint("before_managed_mutation", {
        transactionId: current.transactionId,
        participantIndex: index,
        operation: current.operation,
      });
      let reported;
      try {
        const result = await safeFilesystem.moveExclusive(
          participant.sourceRelativePath,
          participant.destinationRelativePath,
          { source: participant.expectedSourceEvidence.identity, destination: null },
        );
        reported = { mutationState: result.mutationState, durability: result.durability };
      } catch (error) {
        reported = {
          mutationState: MUTATION_VALUES.has(error?.mutationState)
            ? error.mutationState : SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN,
          durability: DURABILITY_VALUES.has(error?.durability)
            ? error.durability : SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
        };
      }
      await this.checkpoint("after_managed_mutation", {
        transactionId: current.transactionId,
        participantIndex: index,
        operation: current.operation,
        mutationState: reported.mutationState,
      });
      const classified = await this.classifyParticipant(participant, root, safeFilesystem);
      if (classified !== "applied"
        || reported.mutationState === SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED) {
        return this.terminalMutation(started, root, safeFilesystem, classified, reported);
      }
      current = nextRecord(started, {
        completedCount: index + 1,
        activeParticipantIndex: null,
        phase: PHASES.PREPARED,
        mutationState: SAFE_FILESYSTEM_MUTATION_STATES.APPLIED,
        durability: reported.mutationState === SAFE_FILESYSTEM_MUTATION_STATES.APPLIED
          ? reported.durability : SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
      });
      await this.publishRecord(root, current, safeFilesystem);
      if (current.operation === "authoritative_removal" && current.durability === "failed") {
        return Object.freeze({ status: "conflict", reason: "durability_failed", transactionId: current.transactionId });
      }
    }
    const applied = nextRecord(current, {
      phase: PHASES.MUTATION_APPLIED,
      mutationState: SAFE_FILESYSTEM_MUTATION_STATES.APPLIED,
      durability: SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
      activeParticipantIndex: null,
    });
    await this.publishRecord(root, applied, safeFilesystem);
    return this.finalizeManifest(applied, root, safeFilesystem);
  }

  async recoverRecord(record, root, safeFilesystem) {
    if (record.operation === "authoritative_removal" && record.durability === "failed") {
      return Object.freeze({ status: "conflict", reason: "durability_failed", transactionId: record.transactionId });
    }
    if (record.phase === PHASES.MANIFEST_ADVANCED) {
      return Object.freeze({ status: "complete", operation: record.operation, transactionId: record.transactionId });
    }
    if (record.phase === PHASES.MUTATION_NOT_APPLIED) {
      if (record.operation === "authoritative_removal") {
        // A terminal proven-NOT_APPLIED attempt with no moved participants has
        // no recovery work. Its independent cleanup intent remains pending and
        // a later attempt must acquire fresh authority/object evidence.
        if (record.completedCount === 0) return Object.freeze({ status: "complete", transactionId: record.transactionId });
        if (!await this.priorManifestIsCurrent(record, root, safeFilesystem)) {
          return Object.freeze({ status: "conflict", reason: "stale_evidence", transactionId: record.transactionId });
        }
        for (let index = 0; index < record.participants.length; index += 1) {
          const expected = index < record.completedCount ? "applied" : "not_applied";
          if (await this.classifyParticipant(record.participants[index], root, safeFilesystem) !== expected) {
            return Object.freeze({ status: "conflict", reason: "ownership_changed", transactionId: record.transactionId });
          }
        }
        const resumed = nextRecord(record, { phase: PHASES.PREPARED, activeParticipantIndex: null,
          mutationState: SAFE_FILESYSTEM_MUTATION_STATES.APPLIED, durability: SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN });
        await this.publishRecord(root, resumed, safeFilesystem);
        return this.continueMutation(resumed, root, safeFilesystem);
      }
      return Object.freeze({ status: "not_applied", operation: record.operation, transactionId: record.transactionId });
    }
    if (record.phase === PHASES.MANIFEST_UNRESOLVED) {
      return this.finalizeManifest(record, root, safeFilesystem);
    }
    if (record.phase === PHASES.MUTATION_STARTED || record.phase === PHASES.MUTATION_UNKNOWN) {
      const participant = record.participants[record.activeParticipantIndex];
      const classified = await this.classifyParticipant(participant, root, safeFilesystem);
      if (classified !== "applied") {
        return this.terminalMutation(record, root, safeFilesystem, classified, {
          mutationState: SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN,
          durability: SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
        });
      }
      const progressed = nextRecord(record, {
        completedCount: record.completedCount + 1,
        activeParticipantIndex: null,
        phase: PHASES.PREPARED,
        mutationState: SAFE_FILESYSTEM_MUTATION_STATES.APPLIED,
        durability: SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
      });
      await this.publishRecord(root, progressed, safeFilesystem);
      return this.continueMutation(progressed, root, safeFilesystem);
    }
    if (record.phase === PHASES.PREPARED) return this.continueMutation(record, root, safeFilesystem);
    return this.finalizeManifest(record, root, safeFilesystem);
  }

  async recover({ storageRoot }) {
    const root = await this.metadata.requireStorageRoot(storageRoot);
    await this.metadata.recover({ storageRoot: root });
    try {
      const names = await this.fs.readdir(path.join(root, MANAGED_MUTATIONS_DIRECTORY));
      if (names.length === 0) return Object.freeze([]);
    } catch (error) {
      if (error?.code === "ENOENT") return Object.freeze([]);
      throw error;
    }
    const safeFilesystem = await this.safeFilesystem(root);
    const transactions = await this.reconstruct(root, safeFilesystem);
    const results = [];
    for (const transaction of transactions) {
      results.push(await this.recoverRecord(transaction.latestRecord, root, safeFilesystem));
    }
    return Object.freeze(results);
  }

  async cleanupProject({ storageRoot, projectId, rootPageId }) {
    requireIdentity(projectId, "projectId");
    requireIdentity(rootPageId, "rootPageId");
    const root = await this.metadata.requireStorageRoot(storageRoot);
    const recovery = await this.recover({ storageRoot: root });
    if (recovery.some((item) => !["complete", "committed", "removed"].includes(item.status))) {
      throw new SafeManagedMutationError("RECOVERY_REQUIRED", "Project cleanup requires recovery.");
    }
    const safeFilesystem = await this.safeFilesystem(root);
    const initial = await this.metadata.observeManifest(root, safeFilesystem);
    if (!initial) return { status: "cleaned", removed: 0, preserved: 0 };
    const project = (initial.manifest.projects || []).find((item) => item.projectId === projectId);
    if (project && project.rootPageId !== rootPageId) {
      throw new SafeManagedMutationError("STALE_AUTHORITY", "Project cleanup authority changed.");
    }
    const entries = initial.manifest.pages.filter((entry) => entry.projectId === projectId)
      .sort((a, b) => a.targetRelativePath < b.targetRelativePath ? -1 : a.targetRelativePath > b.targetRelativePath ? 1 : 0);
    let removed = 0, preserved = 0;
    const directories = new Set();
    for (const entry of entries) {
      if (entry.conflict) { preserved += 1; continue; }
      const current = await this.metadata.observeManifest(root, safeFilesystem);
      if (!entriesEqual(findEntry(current?.manifest || { pages: [] }, projectId, entry.pageId), entry)) {
        preserved += 1;
        continue;
      }
      const files = [
        { kind: "page", sourceRelativePath: entry.targetRelativePath, contentHash: entry.generatedHash },
        ...(entry.assets || []).map((asset) => ({ kind: "asset", referenceId: asset.referenceId, sourceRelativePath: asset.targetRelativePath, contentHash: asset.contentHash })),
      ];
      let verified = true;
      for (const file of files) {
        try {
          const observed = await this.metadata.observeFile(root, file.sourceRelativePath, safeFilesystem);
          if (!observed || observed.sha256 !== file.contentHash) { verified = false; break; }
        } catch (error) {
          if (["PATH_UNSAFE", "UNSAFE_PATH", "INVALID_PATH", "UNEXPECTED_METADATA_OBJECT", "EVIDENCE_UNSTABLE", "IDENTITY_CHANGED", "NOT_FOUND"].includes(error?.code)) { verified = false; break; }
          throw error;
        }
      }
      if (!verified) { preserved += 1; continue; }
      const nextManifest = {
        ...current.manifest,
        pages: current.manifest.pages.filter((item) => item.projectId !== projectId || item.pageId !== entry.pageId),
        projects: (current.manifest.projects || []).map((item) => item.projectId === projectId
          ? { ...item, content: item.content.filter((page) => page.pageId !== entry.pageId) } : item),
      };
      // The caller holds both locks; the initial recovery succeeded, and each
      // preceding page reached a terminal result. Ambiguous results abort this
      // loop below. Keep fresh manifest, hash and identity checks in every commit.
      const result = await this.#commitAfterRecovery({ storageRoot: root, operation: "project_cleanup", projectId,
        pageId: entry.pageId, previousEntry: entry, expectedManifest: current.manifest, nextManifest,
        authority: { rootPageId }, files }, root);
      if (result.status === "conflict" && ["unexpected_local_edit", "stale_evidence"].includes(result.reason)) {
        preserved += 1;
        continue;
      }
      if (result.status !== "removed") throw new SafeManagedMutationError("RECOVERY_REQUIRED", "Project cleanup could not complete safely.");
      removed += 1;
      for (const file of files) {
        let directory = path.posix.dirname(file.sourceRelativePath);
        while (directory !== ".") {
          directories.add(directory);
          directory = path.posix.dirname(directory);
        }
      }
    }
    // Only ancestors of successfully removed managed files are candidates. Never the root or metadata.
    for (const directory of [...directories].sort((a, b) => b.split("/").length - a.split("/").length || a.localeCompare(b))) {
      try { await safeFilesystem.removeEmptyDirectory(directory); }
      catch (error) {
        if (!["NOT_FOUND", "DIRECTORY_NOT_EMPTY", "PATH_UNSAFE", "IDENTITY_CHANGED"].includes(error?.code)) throw error;
      }
    }
    return { status: "cleaned", removed, preserved };
  }

  async commit(input) {
    const root = await this.metadata.requireStorageRoot(input.storageRoot);
    const priorRecovery = await this.recover({ storageRoot: root });
    const blocking = priorRecovery.find((item) => !["complete", "committed", "removed"].includes(item.status));
    if (blocking) {
      return Object.freeze({
        status: "conflict",
        reason: "unresolved_safe_transaction",
        transactionId: blocking.transactionId,
      });
    }
    return this.#commitAfterRecovery(input, root);
  }

  async #commitAfterRecovery(input, root) {
    const safeFilesystem = await this.safeFilesystem(root);
    const manifestObservation = await this.metadata.observeManifest(root, safeFilesystem);
    if (!manifestObservation || !entriesEqual(manifestObservation.manifest, input.expectedManifest)) {
      return Object.freeze({ status: "conflict", reason: "stale_evidence" });
    }
    const transactionId = requireComponent(
      `${input.operation === "relocation" ? "relocate" : "remove"}-${this.randomId()}`,
      "transactionId",
    );
    const files = input.files;
    const participants = [];
    await this.ensureLayout(root, safeFilesystem);
    for (let index = 0; index < files.length; index += 1) {
      const file = files[index];
      const source = requirePath(file.sourceRelativePath);
      const sourceObservation = await this.metadata.observeFile(root, source, safeFilesystem);
      if (!sourceObservation || sourceObservation.sha256 !== file.contentHash) {
        return Object.freeze({ status: "conflict", reason: "unexpected_local_edit", fileKind: file.kind });
      }
      if (input.operation === "authoritative_removal") {
        await this.metadata.syncObservedFile(root, source, evidence(sourceObservation), safeFilesystem);
      }
      let destination;
      if (input.operation !== "relocation") {
        const basename = path.posix.basename(source).replace(/[^A-Za-z0-9._-]/g, "_");
        const directory = input.operation === "authoritative_removal" ? ".docnest/archive" : QUARANTINE_DIRECTORY;
        await this.metadata.ensureDirectory(root, directory, safeFilesystem);
        destination = `${directory}/${transactionId}-${String(index)
          .padStart(4, "0")}-${basename}`;
      } else {
        destination = requirePath(file.destinationRelativePath);
        const directory = path.posix.dirname(destination);
        if (directory !== ".") await this.metadata.ensureDirectory(root, directory, safeFilesystem);
      }
      if (await this.metadata.observeFile(root, destination, safeFilesystem)) {
        return Object.freeze({ status: "conflict", reason: "unmanaged_target_collision", fileKind: file.kind });
      }
      participants.push({
        kind: file.kind,
        referenceId: file.referenceId ?? null,
        sourceRelativePath: source,
        destinationRelativePath: destination,
        expectedSourceEvidence: evidence(sourceObservation),
      });
    }
    const nextManifest = input.nextManifest;
    validateManifest(nextManifest);
    const prepared = validateRecord({
      schemaVersion: SCHEMA_VERSION,
      transactionId,
      recordSequence: 1,
      operation: input.operation,
      projectId: input.projectId,
      pageId: input.pageId,
      ownershipGeneration: input.previousEntry.ownershipId,
      manifestTransactionId: `${transactionId}-manifest`,
      participants,
      expectedPriorManifestEvidence: evidence(manifestObservation),
      nextManifestSha256: sha256(serializeJson(nextManifest)),
      previousEntry: input.previousEntry,
      nextEntry: input.nextEntry || null,
      authority: input.authority || null,
      completedCount: 0,
      activeParticipantIndex: null,
      phase: PHASES.PREPARED,
      mutationState: SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED,
      durability: SAFE_FILESYSTEM_DURABILITY_STATES.NOT_ATTEMPTED,
    });
    await this.publishRecord(root, prepared, safeFilesystem);
    await this.checkpoint("after_managed_intent_publication", { transactionId, operation: input.operation });
    return this.continueMutation(prepared, root, safeFilesystem);
  }
}

module.exports = {
  MANAGED_MUTATIONS_DIRECTORY,
  PHASES,
  SafeManagedMutationCommitter,
  SafeManagedMutationError,
  validateRecord,
};
