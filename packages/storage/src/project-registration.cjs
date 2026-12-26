/*
 * Purpose: Validates roots and reserves collision-safe mirror names before a registration is committed.
 * Used by:
 *   - apps/desktop/main/src/add-project-ipc.cjs
 *   - packages/storage/src/settings-repository.cjs
 */
"use strict";
const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const path = require("node:path");

const rootIdentity = id => id.replace(/-/g, "").toLowerCase();
const folderIdentity = name => name.normalize("NFC").toLowerCase();

// Read-only inspection: registration reserves a namespace in the atomic registry.
// It creates no directory or content, so interruption cannot orphan output. Actual
// sync retains its existing containment, no-follow and manifest ownership checks.
async function inspectDestination(mainFolder, fileSystem = fs) {
  if (typeof mainFolder !== "string" || !path.isAbsolute(mainFolder)) throw new Error("Storage unavailable");
  const canonical = await fileSystem.realpath(mainFolder);
  // macOS aliases such as /var -> /private/var are resolved before walking.
  // A configured final symlink is never accepted as a storage destination.
  if ((await fileSystem.lstat(mainFolder)).isSymbolicLink()) throw new Error("Unsafe storage destination");
  let current = path.parse(canonical).root;
  for (const component of canonical.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, component);
    const stats = await fileSystem.lstat(current);
    if (!stats.isDirectory() || stats.isSymbolicLink()) throw new Error("Unsafe storage destination");
  }
  const stats = await fileSystem.lstat(canonical);
  await fileSystem.access(canonical, constants.R_OK | constants.W_OK | constants.X_OK);
  const entries = await fileSystem.readdir(canonical);
  const latest = await fileSystem.lstat(canonical);
  if (stats.dev !== latest.dev || stats.ino !== latest.ino || latest.isSymbolicLink()
    || await fileSystem.realpath(mainFolder) !== canonical) throw new Error("Storage changed");
  return { entries, canonical, device: stats.dev, inode: stats.ino };
}

function createMirrorFolderName(pageTitle, rootPageId, projects, entries = []) {
  const normalizedTitle = pageTitle.normalize("NFC")
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f-\u009f]/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[.\s-]+|[.\s-]+$/g, "")
    .toLowerCase();
  const fallbackId = rootPageId.replace(/[^a-z0-9]/gi, "").slice(0, 8).toLowerCase();
  // Leave room for suffixes within a filesystem component's byte limit.
  let base = normalizedTitle || `project-${fallbackId}`;
  while (Buffer.byteLength(base, "utf8") > 180) base = Array.from(base).slice(0, -1).join("");
  const existingFolders = new Set(
    [...projects.map((project) => project.relativeMirrorFolder), ...entries].map((name) => name.normalize("NFC").toLowerCase()),
  );

  let candidate = `${base}_notion-mirror`;
  let suffix = 2;
  while (existingFolders.has(candidate.toLowerCase())) {
    candidate = `${base}-${suffix}_notion-mirror`;
    suffix += 1;
  }
  return candidate;
}

module.exports = { rootIdentity, folderIdentity, createMirrorFolderName, inspectDestination };
