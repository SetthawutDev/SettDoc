/*
 * Purpose: Reconciles interrupted storage-location changes before ordinary project writers are admitted.
 * Used by:
 *   - apps/desktop/main/src/storage-change.cjs
 */
"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
function filesystemIdentity(stats) { return { dev: stats.dev, ino: stats.ino }; }
async function inspect(entry) {
  try { return await fs.lstat(entry); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}
function matches(stats, identity) {
  return !!stats && !!identity && stats.isDirectory() && !stats.isSymbolicLink()
    && stats.dev === identity.dev && stats.ino === identity.ino;
}
async function verifyRoots(record) {
  for (const [root, identity] of [[record.originalRoot, record.originalIdentity], [record.destinationRoot, record.destinationIdentity]]) {
    if (await fs.realpath(root) !== root || !matches(await inspect(root), identity)) throw new Error("Migration root changed.");
  }
}
async function reconcileMigration({ record, settings, createFilesystem }) {
  await verifyRoots(record);
  if (![record.originalRoot, record.destinationRoot].includes(settings.mainFolder)) throw new Error("Migration configuration changed.");
  const configured = settings.projects.map((project) => `${project.rootPageId}\0${project.relativeMirrorFolder}`).sort();
  const recorded = record.projects.map((project) => `${project.projectKey}\0${project.relativeMirrorFolder}`).sort();
  if (JSON.stringify(configured) !== JSON.stringify(recorded)) throw new Error("Migration registry changed.");
  const committed = settings.mainFolder === record.destinationRoot;
  let common = record.originalRoot;
  while (true) {
    const relative = path.relative(common, record.destinationRoot);
    if (relative && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) break;
    common = path.dirname(common);
  }
  const filesystem = await createFilesystem(common);
  for (const project of record.projects) {
    await verifyRoots(record);
    const original = path.join(record.originalRoot, project.relativeMirrorFolder);
    const destination = path.join(record.destinationRoot, project.relativeMirrorFolder);
    const source = await inspect(original), target = await inspect(destination);
    if (project.sourceIdentity === null) {
      if (source || target) throw new Error("Unexpected mirror directory.");
    } else if (committed) {
      if (source || !matches(target, project.sourceIdentity)) throw new Error("Committed mirror is not proven.");
    } else if (matches(source, project.sourceIdentity) && !target) {
      // This directory was never moved, or was already safely rolled back.
    } else if (!source && matches(target, project.sourceIdentity)) {
      await filesystem.moveExclusive(path.relative(common, destination), path.relative(common, original));
      if (!matches(await inspect(original), project.sourceIdentity) || await inspect(destination)) throw new Error("Rollback not proven.");
    } else throw new Error("Migration identity is not proven.");
  }
  await verifyRoots(record);
}
module.exports = { reconcileMigration, filesystemIdentity };
