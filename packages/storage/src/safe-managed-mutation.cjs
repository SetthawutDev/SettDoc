/*
 * Purpose: Coordinates journaled relocation, retirement, and project cleanup for proven managed objects.
 * Used by:
 *   - packages/storage/src/safe-page-commit.cjs
 */
"use strict";
const { requireIdentity, findEntry } = require("./internal/managed-mutation/shared.cjs");
const {
  randomUUID,
  fs,
  path,
  SAFE_FILESYSTEM_DURABILITY_STATES,
  SAFE_FILESYSTEM_MUTATION_STATES,
  QUARANTINE_DIRECTORY,
  SafeTransactionMetadataStore,
  validateManifest,
  MANAGED_MUTATIONS_DIRECTORY,
  SCHEMA_VERSION,
  PHASES,
  SafeManagedMutationError,
  requireComponent,
  requirePath,
  evidence,
  serializeJson,
  sha256,
  entriesEqual,
  validateRecord,
} = require("./internal/managed-mutation/shared.cjs");
const { installMethods } = require("./internal/install-methods.cjs");
const publication = require("./internal/managed-mutation/publication.cjs");

// Public facade: validation and state-machine bodies live in the named method groups below.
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
  #commitAfterRecovery(input, root) {
    return publication.commitAfterRecovery.call(this, input, root);
  }
}

installMethods(SafeManagedMutationCommitter.prototype, [
  require('./internal/managed-mutation/journal.cjs'),
  require('./internal/managed-mutation/manifest.cjs'),
  require('./internal/managed-mutation/mutation.cjs'),
  require('./internal/managed-mutation/recovery.cjs'),
]);


module.exports = {
  MANAGED_MUTATIONS_DIRECTORY,
  PHASES,
  SafeManagedMutationCommitter,
  SafeManagedMutationError,
  validateRecord,
};
