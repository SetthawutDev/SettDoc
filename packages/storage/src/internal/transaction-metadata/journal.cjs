/*
 * Purpose: Publishes and reconstructs ordered immutable records; partial history is never treated as successful recovery.
 * Used by:
 *   - packages/storage/src/safe-transaction-metadata.cjs
 */
"use strict";
const {
  withJournalRead,
  fs,
  path,
  SAFE_FILESYSTEM_MUTATION_STATES,
  TRANSACTIONS_DIRECTORY,
  TRANSACTION_PHASES,
  MUTATION_VALUES,
  SafeTransactionMetadataError,
  requireSafeComponent,
  createTransactionRecord,
  serializeJson,
  sameEvidence,
  recordEvidence,
  transitionAllowed,
} = require("./shared.cjs");

module.exports = {
transactionDirectory(transactionId) {
    return `${TRANSACTIONS_DIRECTORY}/${requireSafeComponent(transactionId, "transactionId")}`;
  },

recordRelativePath(record) {
    return `${this.transactionDirectory(record.transactionId)}/${String(record.recordSequence)
      .padStart(4, "0")}-${record.phase}.json`;
  },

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
  },

// Order journal and manifest changes around the checked mutation so a restart can distinguish
// intent from completed publication.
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
  },

async publishRecord({ storageRoot, record }) {
    const root = await this.requireStorageRoot(storageRoot);
    const safeFilesystem = await this.safeFilesystem(root);
    const validated = createTransactionRecord(record);
    await this.ensureLayout(root, safeFilesystem, validated.transactionId);
    return this.publishRecordLocked(root, validated, safeFilesystem);
  },

async readTransactionRecords(root, transactionId, safeFilesystem) {
    return withJournalRead(root, this.transactionDirectory(transactionId), safeFilesystem,
      () => this.readTransactionRecordsUncached(root, transactionId, safeFilesystem));
  },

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
  },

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
};
