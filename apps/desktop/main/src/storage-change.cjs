/*
 * Purpose: Coordinates destination validation and journaled mirror relocation behind the write barrier.
 * Used by:
 *   - apps/desktop/main/src/main.cjs
 *   - tests/helpers/migration-crash.cjs
 *   - tests/integration/desktop-storage-change.test.cjs
 *   - tests/integration/restart-recovery.test.cjs
 */
"use strict";
const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const path = require("node:path");
const { validateStorageChangeCommand } = require("../../../../packages/shared-contracts/src/desktop-storage-change.cjs");

const { StorageMigrationRepository } = require("../../../../packages/storage/src/storage-migration-repository.cjs");
const { reconcileMigration, filesystemIdentity } = require("./storage-migration-recovery.cjs");

function inside(root, entry) {
  const relative = path.relative(root, entry);
  return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}
async function writableDirectory(input) {
  const canonical = await fs.realpath(input);
  if (!(await fs.stat(canonical)).isDirectory()) throw new Error("Unavailable directory");
  await fs.access(canonical, constants.W_OK);
  // Reject read-only mode bits even when tests or a privileged process can access it.
  if (((await fs.stat(canonical)).mode & 0o222) === 0) throw new Error("Read-only directory");
  return canonical;
}
async function absent(entry) {
  try { await fs.lstat(entry); } catch (error) { if (error.code === "ENOENT") return; throw error; }
  throw new Error("Occupied destination");
}
function createStorageChangeService({ repository, syncCoordinator, pickFolder, createFilesystem, migrationRepository = new StorageMigrationRepository({ stateDirectory: repository.stateDirectory }) }) {
  let state = null;
  let pending = null;
  let selectedSettings = null;
  const snapshot = () => state ? { ...state } : null;
  async function recoverStartup() {
    let record;
    try { record = (await migrationRepository.load()).migration; }
    catch { record = undefined; }
    if (record === null) return;
    const settings = await repository.load();
    state = { currentPath: record?.originalRoot ?? settings.mainFolder ?? "Not configured",
      newPath: record?.destinationRoot ?? "Unavailable", phase: "failure", recoveryRequired: true };
    try {
      await syncCoordinator.withStorageChange(async () => {
        try {
          if (!record) throw new Error("Invalid migration metadata.");
          await reconcileMigration({ record, settings: await repository.load(), createFilesystem });
          await migrationRepository.clear();
        } catch { throw Object.assign(new Error("Storage recovery is required."), { storageRecoveryRequired: true }); }
      });
      state = null;
    } catch { /* Keep the existing recovery surface and durable writer gate. */ }
  }
  async function selectCandidate() {
    if (state?.recoveryRequired) return snapshot();
    const selected = await pickFolder().catch(() => null);
    if (!selected) return snapshot();
    const settings = await repository.load();
    try {
      const candidate = await writableDirectory(selected);
      if (settings.mainFolder === null) {
        await repository.setMainFolder(candidate);
        state = null;
        return null;
      }
      const current = await fs.realpath(settings.mainFolder).catch(() => path.resolve(settings.mainFolder));
      if (current === candidate || inside(current, candidate) || inside(candidate, current)) throw new Error("Related roots");
      selectedSettings = settings;
      state = { currentPath: settings.mainFolder, newPath: candidate, phase: "choice" };
    } catch {
      // Safe text only. Selection errors do not persist or modify storage.
      state = { currentPath: settings.mainFolder ?? "Not configured", newPath: selected, phase: "invalidDestination" };
      selectedSettings = null;
    }
    return snapshot();
  }
  async function migrate(move) {
    if (!selectedSettings || !state || state.recoveryRequired || !["choice", "failure", "originalUnavailable"].includes(state.phase)) return snapshot();
    const original = selectedSettings;
    const destination = state.newPath;
    state.phase = move ? "moving" : "creatingFresh";
    let committed = false;
    try {
      await syncCoordinator.withStorageChange(async () => {
        const latest = await repository.load();
        if (latest.mainFolder !== original.mainFolder || JSON.stringify(latest.projects) !== JSON.stringify(original.projects)) throw new Error("Configuration changed");
        if (await writableDirectory(destination) !== destination) throw new Error("Destination changed");
        const targets = original.projects.map((project) => {
          // Existing registry paths are validated by SettingsRepository. Nested project
          // directories cannot be moved independently without changing ownership semantics.
          if (path.basename(project.relativeMirrorFolder) !== project.relativeMirrorFolder) throw new Error("Unsupported nested mirror");
          return { projectKey: project.rootPageId, relativeMirrorFolder: project.relativeMirrorFolder, source: path.join(original.mainFolder, project.relativeMirrorFolder), target: path.join(destination, project.relativeMirrorFolder) };
        });
        const names = new Set();
        for (const item of targets) {
          const name = path.basename(item.target).normalize("NFC").toLowerCase();
          if (names.has(name)) throw new Error("Overlapping projects");
          names.add(name);
          await absent(item.target);
        }
        let journalStarted = false;
        let filesystem;
        let common;
        try {
          if (move) {
            const sourceRoot = await writableDirectory(original.mainFolder);
            if (sourceRoot !== original.mainFolder) throw new Error("Source changed");
            if ((await fs.stat(sourceRoot)).dev !== (await fs.stat(destination)).dev) throw new Error("Cross-volume move unsupported");
            common = sourceRoot;
            while (!inside(common, destination)) common = path.dirname(common);
            filesystem = await createFilesystem(common);
            // Validate the entire pool before the first exclusive native rename.
            for (const item of targets) {
              const stats = await fs.lstat(item.source).catch((error) => { if (error.code === "ENOENT") return null; throw error; });
              item.identity = stats;
              if (stats && (!stats.isDirectory() || stats.isSymbolicLink() || stats.dev !== (await fs.stat(destination)).dev)) throw new Error("Unsafe source");
            }
            const record = {
              operation: "move_existing_mirrors", originalRoot: sourceRoot, destinationRoot: destination,
              originalIdentity: filesystemIdentity(await fs.stat(sourceRoot)),
              destinationIdentity: filesystemIdentity(await fs.stat(destination)), phase: "intent",
              projects: targets.map((item) => ({ projectKey: item.projectKey, relativeMirrorFolder: item.relativeMirrorFolder,
                sourceIdentity: item.identity ? filesystemIdentity(item.identity) : null })),
            };
            journalStarted = true;
            await migrationRepository.save(record);
            for (const item of targets.filter((item) => item.identity)) {
              const current = await fs.lstat(item.source);
              if (!current.isDirectory() || current.isSymbolicLink() || current.ino !== item.identity.ino || current.dev !== item.identity.dev) throw new Error("Source changed");
              await filesystem.moveExclusive(path.relative(common, item.source), path.relative(common, item.target));
            }
          }
          if (move) {
            // Prove the complete moved pool before committing configuration.
            const record = (await migrationRepository.load()).migration;
            await reconcileMigration({ record, settings: { ...original, mainFolder: destination }, createFilesystem });
          }
          await repository.setMainFolder(destination);
          committed = true;
          if (move) await migrationRepository.clear();
        } catch (error) {
          if (journalStarted) {
            try {
              const record = (await migrationRepository.load()).migration;
              if (record) await reconcileMigration({ record, settings: await repository.load(), createFilesystem });
              await migrationRepository.clear();
            } catch {
              state.recoveryRequired = true;
              throw Object.assign(new Error("Storage recovery is required."), { storageRecoveryRequired: true });
            }
          }
          throw error;
        }
      });
    } catch {
      // Configuration commit is irreversible even if subsequent coordinator refresh fails.
      if (!committed || state.recoveryRequired) { state.phase = "failure"; return snapshot(); }
    }
    state.phase = move ? "moved" : "createdFresh";
    if (!move) {
      for (const project of original.projects) {
        try { Promise.resolve(syncCoordinator.runProject({ projectKey: project.rootPageId, mode: "full" })).catch(() => {}); }
        catch { /* Normal coordinator state owns later sync failures. */ }
      }
    }
    return snapshot();
  }
  return {
    recoverStartup,
    getSnapshot: async () => snapshot(),
    perform(input) {
      const command = validateStorageChangeCommand(input);
      if (pending) return pending;
      pending = Promise.resolve().then(() => {
        if (command.type === "selectCandidate") return selectCandidate();
        if (command.type === "cancel") {
          if (state?.recoveryRequired) return snapshot();
          state = null; selectedSettings = null; return null;
        }
        return migrate(command.type === "moveExistingMirrors");
      }).finally(() => { pending = null; });
      return pending;
    },
  };
}
module.exports = { createStorageChangeService };
