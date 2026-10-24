"use strict";
const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const path = require("node:path");
const { validateManifest } = require("../../../../packages/storage/src/safe-page-commit.cjs");
const { SafeTransactionMetadataStore } = require("../../../../packages/storage/src/safe-transaction-metadata.cjs");
const { SafeSinglePageCommitter } = require("../../../../packages/storage/src/safe-single-page-commit.cjs");
const { SafeManagedMutationCommitter } = require("../../../../packages/storage/src/safe-managed-mutation.cjs");

async function requireCompletedTransactions(root, names) {
  // Reuse Storage's record and transition validation, without invoking its
  // recovery/layout/mutation methods. Retained completed records and quarantine
  // bytes are normal; their presence alone is not an operational failure.
  const denyMutation = async () => { throw new Error("Read-only status observation."); };
  const metadata = new SafeTransactionMetadataStore({ safeFilesystemFactory: denyMutation });
  const pages = new SafeSinglePageCommitter({ safeFilesystemFactory: denyMutation });
  const managed = new SafeManagedMutationCommitter({ safeFilesystemFactory: denyMutation });
  const inspection = { async inspectEntry(relative) {
    const target = path.resolve(root, relative);
    if (!target.startsWith(`${root}${path.sep}`) || await fs.realpath(target) !== target) throw Error("Unsafe metadata path.");
    const stat = await fs.lstat(target, { bigint: true });
    if (stat.isSymbolicLink() || stat.isFile() && stat.size > 1024n * 1024n) throw Error("Unsafe metadata object.");
    return { exists: true, type: stat.isFile() ? "file" : stat.isDirectory() ? "directory" : "other",
      device: String(stat.dev), inode: String(stat.ino), size: String(stat.size) };
  } };
  const directories = [
    ["transactions", async id => (await metadata.readTransactionRecords(root, id, inspection)).at(-1)],
    ["page-transactions", async id => (await pages.readRecords(root, id, inspection)).at(-1)],
    ["managed-mutations", async id => (await managed.readTransaction(root, id, inspection)).latestRecord],
  ];
  for (const [name, read] of directories) {
    if (!names.includes(name)) continue;
    const relative = `.docnest/${name}`;
    if ((await inspection.inspectEntry(relative)).type !== "directory") throw Error("Invalid metadata directory.");
    for (const id of await fs.readdir(path.join(root, relative))) {
      if ((await inspection.inspectEntry(`${relative}/${id}`)).type !== "directory") throw Error("Invalid transaction directory.");
      if ((await read(id))?.phase !== "manifest_advanced") throw Error("Recovery requires review.");
    }
  }
}

// Reads metadata only. Never prepares a mirror, acquires writer locks, performs
// recovery, compiles helpers, reads Markdown, or contacts Notion.
async function readWidgetProject(settings, project) {
  if (!settings.mainFolder) throw new Error("Storage unavailable.");
  const main = await fs.realpath(settings.mainFolder);
  const root = path.resolve(main, project.relativeMirrorFolder);
  if (!root.startsWith(`${main}${path.sep}`)) throw new Error("Unsafe project root.");
  try {
    for (const directory of [root, path.join(root, ".docnest")]) {
      const stats = await fs.lstat(directory);
      if (!stats.isDirectory() || stats.isSymbolicLink()) throw new Error("Unsafe metadata directory.");
      if (await fs.realpath(directory) !== directory) throw new Error("Unsafe metadata path.");
    }
  } catch (error) {
    if (error.code === "ENOENT") return { known: true, hasCommittedState: false, hasUnresolvedConflict: false, lastSuccessfulSyncAt: null };
    throw error;
  }
  const directory = path.join(root, ".docnest");
  // An unfinished mutation or lock cannot establish a trustworthy idle state.
  const names = await fs.readdir(directory);
  if (names.some(name => /intent|\.lock$/.test(name))) throw new Error("Metadata is in use or recovery is pending.");
  await requireCompletedTransactions(root, names);
  let handle;
  try {
    handle = await fs.open(path.join(directory, "manifest.json"), constants.O_RDONLY | constants.O_NOFOLLOW);
    const stats = await handle.stat();
    if (!stats.isFile() || stats.size > 16 * 1024 * 1024) throw new Error("Invalid manifest.");
    const manifest = validateManifest(JSON.parse(await handle.readFile("utf8")));
    const stored = (manifest.projects ?? []).find(p => p.projectId === project.rootPageId);
    if (stored && stored.rootPageId !== project.rootPageId) throw new Error("Project identity mismatch.");
    return { known: true, hasCommittedState: Boolean(stored), lastSuccessfulSyncAt: stored?.lastSuccessfulSyncAt ?? null,
      hasUnresolvedConflict: manifest.pages.some(p => p.projectId === project.rootPageId && p.conflict?.state === "unresolved") };
  } catch (error) {
    if (error.code === "ENOENT") return { known: true, hasCommittedState: false, hasUnresolvedConflict: false, lastSuccessfulSyncAt: null };
    throw error;
  } finally { await handle?.close(); }
}
module.exports = { readWidgetProject };
