/*
 * Purpose: Publishes and reconstructs ordered immutable records; partial history is never treated as successful recovery.
 * Used by:
 *   - packages/storage/src/safe-single-page-commit.cjs
 */
"use strict";
const {
  withJournalRead,
  fs,
  path,
  SAFE_FILESYSTEM_MUTATION_STATES,
  PAGE_TRANSACTIONS_DIRECTORY,
  PAGE_TRANSACTION_PHASES,
  MUTATION_VALUES,
  SafeSinglePageCommitError,
  serializeJson,
  requireSafeComponent,
  evidenceFromObservation,
  sameEvidence,
  transitionAllowed,
  validateTransactionRecord,
  bundleTransitionAllowed,
} = require("./shared.cjs");

module.exports = {
async safeFilesystem(root) {
    const safeFilesystem = await this.safeFilesystemFactory(root);
    if (!safeFilesystem
      || typeof safeFilesystem.inspectEntry !== "function"
      || typeof safeFilesystem.publishExclusive !== "function"
      || typeof safeFilesystem.exchangeEntries !== "function") {
      throw new TypeError("A complete SafeFilesystem implementation is required.");
    }
    return safeFilesystem;
  },

transactionDirectory(transactionId) {
    return `${PAGE_TRANSACTIONS_DIRECTORY}/${requireSafeComponent(transactionId, "transactionId")}`;
  },

recordRelativePath(record) {
    return `${this.transactionDirectory(record.transactionId)}/${String(record.recordSequence)
      .padStart(4, "0")}-${record.phase}.json`;
  },

async ensureLayout(root, safeFilesystem, transactionId = null) {
    await this.metadata.ensureLayout(root, safeFilesystem);
    await this.metadata.ensureDirectory(root, PAGE_TRANSACTIONS_DIRECTORY, safeFilesystem);
    if (transactionId !== null) {
      await this.metadata.ensureDirectory(
        root,
        this.transactionDirectory(transactionId),
        safeFilesystem,
      );
    }
  },

// Order journal and manifest changes around the checked mutation so a restart can distinguish
// intent from completed publication.
async publishRecord(root, record, safeFilesystem) {
    const validated = validateTransactionRecord(record);
    await this.ensureLayout(root, safeFilesystem, validated.transactionId);
    const targetRelativePath = this.recordRelativePath(validated);
    const stageId = requireSafeComponent(this.randomId(), "record stage identity");
    const stagedRelativePath = `${this.transactionDirectory(validated.transactionId)}/.stage-${String(
      validated.recordSequence,
    ).padStart(4, "0")}-${stageId}.json`;
    const staged = await this.metadata.writeExclusiveSynced(
      root,
      stagedRelativePath,
      serializeJson(validated),
      safeFilesystem,
    );

    let reportedState;
    try {
      const result = await safeFilesystem.publishExclusive(stagedRelativePath, targetRelativePath);
      reportedState = result.mutationState;
    } catch (error) {
      reportedState = MUTATION_VALUES.has(error?.mutationState)
        ? error.mutationState
        : SAFE_FILESYSTEM_MUTATION_STATES.UNKNOWN;
    }

    const [published, remaining] = await Promise.all([
      this.metadata.observeFile(root, targetRelativePath, safeFilesystem),
      this.metadata.observeFile(root, stagedRelativePath, safeFilesystem),
    ]);
    if (sameEvidence(evidenceFromObservation(published), evidenceFromObservation(staged))
      && remaining === null
      && reportedState !== SAFE_FILESYSTEM_MUTATION_STATES.NOT_APPLIED) {
      await this.metadata.syncDirectory(
        root,
        path.posix.dirname(targetRelativePath),
        safeFilesystem,
      );
      const verified = await this.metadata.observeFile(root, targetRelativePath, safeFilesystem);
      if (sameEvidence(evidenceFromObservation(verified), evidenceFromObservation(staged))) {
        return validated;
      }
    }
    throw new SafeSinglePageCommitError(
      published ? "TRANSACTION_COLLISION" : "TRANSACTION_PUBLICATION_UNRESOLVED",
      "The page transaction record could not be published safely.",
      {
        transactionId: validated.transactionId,
        mutationState: "unknown",
        durability: "unknown",
      },
    );
  },

async readRecords(root, transactionId, safeFilesystem) {
    return withJournalRead(root, this.transactionDirectory(transactionId), safeFilesystem,
      () => this.readRecordsUncached(root, transactionId, safeFilesystem));
  },

async readRecordsUncached(root, transactionId, safeFilesystem) {
    const directory = this.transactionDirectory(transactionId);
    const names = (await this.fs.readdir(this.metadata.absolutePath(root, directory))).sort();
    const records = [];
    for (const name of names) {
      if (name.startsWith(".stage-")) continue;
      const match = /^(\d{4})-([a-z_]+)\.json$/.exec(name);
      if (!match) {
        throw new SafeSinglePageCommitError(
          "INVALID_TRANSACTION",
          "A page transaction contains unexpected metadata.",
          { transactionId },
        );
      }
      const observed = await this.metadata.observeFile(
        root,
        `${directory}/${name}`,
        safeFilesystem,
      );
      let record;
      try {
        record = validateTransactionRecord(JSON.parse(observed.bytes.toString("utf8")));
      } catch (error) {
        if (error instanceof SafeSinglePageCommitError) throw error;
        throw new SafeSinglePageCommitError(
          "INVALID_TRANSACTION",
          "A page transaction record is malformed.",
          { cause: error, transactionId },
        );
      }
      if (record.transactionId !== transactionId
        || record.recordSequence !== Number(match[1])
        || record.phase !== match[2]) {
        throw new SafeSinglePageCommitError(
          "INVALID_TRANSACTION",
          "A page transaction filename does not match its record.",
          { transactionId },
        );
      }
      records.push(record);
    }
    if (records.length === 0
      || records[0].recordSequence !== 1
      || records[0].phase !== PAGE_TRANSACTION_PHASES.PREPARED) {
      throw new SafeSinglePageCommitError(
        "INVALID_TRANSACTION",
        "A page transaction does not begin with prepared evidence.",
        { transactionId },
      );
    }
    for (let index = 1; index < records.length; index += 1) {
      const allowed = records[index].schemaVersion === 2
        ? records[index - 1].schemaVersion === 2
          && bundleTransitionAllowed(records[index - 1], records[index])
        : records[index - 1].schemaVersion === 1
          && transitionAllowed(records[index - 1], records[index]);
      if (!allowed) {
        throw new SafeSinglePageCommitError(
          "INVALID_TRANSACTION",
          "A page transaction sequence is invalid.",
          { transactionId },
        );
      }
    }
    return records;
  },

async reconstruct(root, safeFilesystem) {
    await this.ensureLayout(root, safeFilesystem);
    const names = (await this.fs.readdir(
      this.metadata.absolutePath(root, PAGE_TRANSACTIONS_DIRECTORY),
    )).sort();
    const transactions = [];
    for (const transactionId of names) {
      requireSafeComponent(transactionId, "transactionId");
      const inspected = await safeFilesystem.inspectEntry(this.transactionDirectory(transactionId));
      if (!inspected.exists || inspected.type !== "directory") {
        throw new SafeSinglePageCommitError(
          "INVALID_TRANSACTION",
          "A page transaction container is unsafe.",
          { transactionId },
        );
      }
      const records = await this.readRecords(root, transactionId, safeFilesystem);
      transactions.push(Object.freeze({
        transactionId,
        latestRecord: records[records.length - 1],
      }));
    }
    return transactions;
  }
};
