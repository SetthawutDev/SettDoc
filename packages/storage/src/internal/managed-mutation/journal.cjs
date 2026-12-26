/*
 * Purpose: Publishes and reconstructs ordered immutable records; partial history is never treated as successful recovery.
 * Used by:
 *   - packages/storage/src/safe-managed-mutation.cjs
 */
"use strict";
const {
  withJournalRead,
  fs,
  path,
  SAFE_FILESYSTEM_MUTATION_STATES,
  MANAGED_MUTATIONS_DIRECTORY,
  PHASES,
  MUTATION_VALUES,
  SafeManagedMutationError,
  requireComponent,
  evidence,
  sameEvidence,
  serializeJson,
  validateRecord,
  transitionAllowed,
} = require("./shared.cjs");

module.exports = {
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
  },

transactionDirectory(transactionId) {
    return `${MANAGED_MUTATIONS_DIRECTORY}/${requireComponent(transactionId, "transactionId")}`;
  },

recordPath(record) {
    return `${this.transactionDirectory(record.transactionId)}/${String(record.recordSequence)
      .padStart(4, "0")}-${record.phase}.json`;
  },

async ensureLayout(root, safeFilesystem, transactionId = null) {
    await this.metadata.ensureLayout(root, safeFilesystem);
    await this.metadata.ensureDirectory(root, MANAGED_MUTATIONS_DIRECTORY, safeFilesystem);
    if (transactionId) {
      await this.metadata.ensureDirectory(root, this.transactionDirectory(transactionId), safeFilesystem);
    }
  },

// Order journal and manifest changes around the checked mutation so a restart can distinguish
// intent from completed publication.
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
  },

async readTransaction(root, transactionId, safeFilesystem) {
    return withJournalRead(root, this.transactionDirectory(transactionId), safeFilesystem,
      () => this.readTransactionUncached(root, transactionId, safeFilesystem));
  },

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
  },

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
};
