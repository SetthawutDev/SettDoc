/*
 * Purpose: Performs the prepared managed operation only after recovery has admitted the writer.
 * Used by:
 *   - packages/storage/src/safe-managed-mutation.cjs
 */
"use strict";
const {
  path,
  SAFE_FILESYSTEM_DURABILITY_STATES,
  SAFE_FILESYSTEM_MUTATION_STATES,
  QUARANTINE_DIRECTORY,
  validateManifest,
  SCHEMA_VERSION,
  PHASES,
  requireComponent,
  requirePath,
  evidence,
  serializeJson,
  sha256,
  entriesEqual,
  validateRecord,
} = require("./shared.cjs");

module.exports = {
// Restart decisions must follow durable evidence; an uncertain or partial mutation cannot be
// promoted to a successful commit.
async commitAfterRecovery(input, root) {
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
};
