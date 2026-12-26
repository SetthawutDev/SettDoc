/*
 * Purpose: Shares verified immutable journal observations within one operation without turning cached reads into write authority.
 * Used by:
 *   - packages/storage/src/internal/managed-mutation/records.cjs
 *   - packages/storage/src/internal/page-commit/primitives.cjs
 *   - packages/storage/src/internal/single-page-commit/primitives.cjs
 *   - packages/storage/src/internal/transaction-metadata/records.cjs
 *   - tests/engine/performance-optimization.test.cjs
 */
"use strict";
const { AsyncLocalStorage } = require("node:async_hooks");
const { constants } = require("node:fs");
const { createHash } = require("node:crypto");
const path = require("node:path");

// Only journal READ evidence is reused, and only inside an exclusive sync run.
// Recovery still reconstructs/validates every sequence. Managed file reads and
// all native mutation checks remain outside this cache.
const runs = new AsyncLocalStorage();
const reads = new AsyncLocalStorage();
function withJournalReadCache(root, operation) {
  const run = { root, observations: new Map() };
  return runs.run(run, async () => {
    try { return await operation(); }
    finally { run.observations.clear(); }
  });
}
function sameDirectory(a, b) {
  return a?.exists && b?.exists && a.type === "directory" && b.type === "directory"
    && typeof a.device === "string" && typeof a.inode === "string"
    && a.device === b.device && a.inode === b.inode;
}
async function withJournalRead(root, directory, safe, operation) {
  const run = runs.getStore();
  if (run?.root !== root
    || !/^\.docnest\/(transactions|page-transactions|managed-mutations)\/[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(directory)) return operation();
  const before = await safe.inspectEntry(directory);
  if (!sameDirectory(before, before)) return operation();
  const result = await reads.run({ run, root, directory }, operation);
  const after = await safe.inspectEntry(directory);
  if (!sameDirectory(before, after)) {
    throw Object.assign(new Error("Journal directory evidence changed."), { code: "EVIDENCE_UNSTABLE" });
  }
  return result;
}
function context(root, relative) {
  const read = reads.getStore();
  return read?.root === root && path.dirname(relative) === read.directory ? read : null;
}
function rememberJournalObservation(root, relative, observation) {
  const read = context(root, relative);
  if (!read) return;
  const cache = read.run.observations;
  if (cache.size >= 4096 && !cache.has(relative)) cache.delete(cache.keys().next().value);
  // No content is retained: only native-verified identity and the byte hash.
  cache.set(relative, { identity: observation.identity, sha256: observation.sha256 });
}
// Release the opened resource on both success and failure; inspection errors must not leave a
// descriptor owned by a later operation.
async function readJournalObservation(root, relative, fileSystem) {
  const read = context(root, relative);
  const known = read?.run.observations.get(relative);
  if (!known || typeof fileSystem.lstat !== "function") return null;
  let handle;
  try {
    handle = await fileSystem.open(path.join(root, relative), constants.O_RDONLY | constants.O_NOFOLLOW);
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.nlink !== 1n || typeof before.ctimeNs !== "bigint") return null;
    const identity = { type: "file", device: String(before.dev), inode: String(before.ino), size: String(before.size) };
    if (Object.keys(identity).some(key => identity[key] !== known.identity[key])) return null;
    const bytes = await handle.readFile();
    const after = await handle.stat({ bigint: true });
    const current = await fileSystem.lstat(path.join(root, relative), { bigint: true });
    if (!current.isFile() || current.nlink !== 1n || current.dev !== before.dev || current.ino !== before.ino
      || current.size !== before.size || after.size !== before.size
      || before.ctimeNs !== after.ctimeNs || before.mtimeNs !== after.mtimeNs
      || current.ctimeNs !== after.ctimeNs || current.mtimeNs !== after.mtimeNs) return null;
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (sha256 !== known.sha256) return null;
    return Object.freeze({ identity: Object.freeze(identity), sha256, bytes });
  } catch {
    // Changed, missing, linked or unsupported evidence uses the original native
    // observation path, including its normal failure classification.
    return null;
  } finally {
    if (handle) await handle.close();
  }
}
module.exports = { withJournalReadCache, withJournalRead, rememberJournalObservation, readJournalObservation };
