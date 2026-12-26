/*
 * Purpose: Persists relocation intent and recovery evidence separately from ordinary settings.
 * Used by:
 *   - apps/desktop/main/src/storage-change.cjs
 *   - packages/storage/src/read-only-project-storage.cjs
 *   - tests/integration/restart-recovery.test.cjs
 */
"use strict";
const path = require("node:path");
const { AtomicAppState, exact, identity } = require("./atomic-app-state.cjs");
function validateFilesystemIdentity(value) {
  exact(value, ["dev", "ino"]);
  if (!Number.isSafeInteger(value.dev) || value.dev < 0 || !Number.isSafeInteger(value.ino) || value.ino <= 0) throw new Error("Invalid filesystem identity.");
}
// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function validateMigration(value) {
  exact(value, ["schemaVersion", "migration"]);
  if (value.schemaVersion !== 1) throw new Error("Unsupported migration schema.");
  const record = value.migration;
  if (record === null) return value;
  exact(record, ["operation", "originalRoot", "destinationRoot", "originalIdentity", "destinationIdentity", "projects", "phase"]);
  if (record.operation !== "move_existing_mirrors" || record.phase !== "intent") throw new Error("Invalid migration operation.");
  for (const root of [record.originalRoot, record.destinationRoot]) {
    identity(root);
    if (!path.isAbsolute(root) || path.normalize(root) !== root) throw new Error("Invalid migration root.");
  }
  const relative = path.relative(record.originalRoot, record.destinationRoot);
  if (!relative || (!relative.startsWith(`..${path.sep}`) && relative !== "..")
    || !path.relative(record.destinationRoot, record.originalRoot).startsWith(`..${path.sep}`)) throw new Error("Related migration roots.");
  validateFilesystemIdentity(record.originalIdentity); validateFilesystemIdentity(record.destinationIdentity);
  if (record.originalIdentity.dev !== record.destinationIdentity.dev) throw new Error("Cross-volume migration.");
  if (!Array.isArray(record.projects)) throw new Error("Invalid migration projects.");
  const ids = new Set(), folders = new Set();
  for (const project of record.projects) {
    exact(project, ["projectKey", "relativeMirrorFolder", "sourceIdentity"]);
    identity(project.projectKey); identity(project.relativeMirrorFolder);
    const folder = project.relativeMirrorFolder;
    if (folder === "." || folder === ".." || folder.includes("/") || folder.includes("\\")) throw new Error("Unsafe migration folder.");
    const normalized = folder.normalize("NFC").toLowerCase();
    if (ids.has(project.projectKey) || folders.has(normalized)) throw new Error("Duplicate migration project.");
    ids.add(project.projectKey); folders.add(normalized);
    if (project.sourceIdentity !== null) {
      validateFilesystemIdentity(project.sourceIdentity);
      if (project.sourceIdentity.dev !== record.originalIdentity.dev) throw new Error("Invalid source volume.");
    }
  }
  return value;
}
class StorageMigrationRepository extends AtomicAppState {
  constructor(options) { super({ ...options, fileName: "storage-migration.json", validate: validateMigration, empty: () => ({ schemaVersion: 1, migration: null }) }); }
  save(migration) { return this.mutate(() => ({ schemaVersion: 1, migration })); }
  clear() { return this.save(null); }
}
module.exports = { StorageMigrationRepository, validateMigration };
