/*
 * Purpose: Provides anchored observations and checked metadata I/O while retaining object identity and durability evidence.
 * Used by:
 *   - packages/storage/src/safe-transaction-metadata.cjs
 */
"use strict";
const {
  readJournalObservation,
  rememberJournalObservation,
  constants,
  fs,
  path,
  STATE_DIRECTORY,
  TRANSACTIONS_DIRECTORY,
  QUARANTINE_DIRECTORY,
  SafeTransactionMetadataError,
  sha256,
  isMissing,
  requireSafeComponent,
  requireStorageRelativePath,
  identityFromInspection,
  identityFromStat,
  sameIdentity,
  sameEvidence,
  recordEvidence,
} = require("./shared.cjs");

module.exports = {
// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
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
  },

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

absolutePath(root, relativePath) {
    const canonical = requireStorageRelativePath(relativePath, { internal: true });
    return path.join(root, ...canonical.split("/"));
  },

// Release the opened resource on both success and failure; inspection errors must not leave a
// descriptor owned by a later operation.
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
  },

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
  },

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
  },

// Release the opened resource on both success and failure; inspection errors must not leave a
// descriptor owned by a later operation.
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
  },

// Release the opened resource on both success and failure; inspection errors must not leave a
// descriptor owned by a later operation.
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
  },

// Order journal and manifest changes around the checked mutation so a restart can distinguish
// intent from completed publication.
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
  },

// Release the opened resource on both success and failure; inspection errors must not leave a
// descriptor owned by a later operation.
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
  },

async syncMutationDirectories(root, relativePaths, safeFilesystem) {
    for (const directory of new Set(relativePaths.map((relative) => path.posix.dirname(relative)))) {
      await this.syncDirectory(root, directory === "." ? "" : directory, safeFilesystem);
    }
  },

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
};
