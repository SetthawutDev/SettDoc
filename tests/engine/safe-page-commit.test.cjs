/*
 * Purpose: Checks safe page commit behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const { createPageCandidate } = require("../../packages/sync-core/src/page-candidate.cjs");
const {
  createLegacyUnsafeSinglePageCommitterForTests,
} = require("../../packages/storage/src/safe-page-commit.cjs");

async function temporaryStorage(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-safe-commit-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

function candidate(markdown, targetRelativePath = path.join("pages", "one", "index.md")) {
  return createPageCandidate({
    projectId: "project-1",
    pageId: "page-1",
    targetRelativePath,
    markdown,
  });
}

function legacyCommitter(options = {}) {
  return createLegacyUnsafeSinglePageCommitterForTests(options);
}

async function readManifest(root) {
  return JSON.parse(await fs.readFile(path.join(root, ".docnest", "manifest.json"), "utf8"));
}

function entryFrom(manifest) {
  return manifest.pages.find((entry) => entry.projectId === "project-1" && entry.pageId === "page-1");
}

test("sync-core creates an immutable candidate with a verified content hash", () => {
  const proposed = candidate("# Candidate\n");

  assert.equal(Object.isFrozen(proposed), true);
  assert.match(proposed.generatedHash, /^[a-f0-9]{64}$/);
  assert.throws(
    () => createPageCandidate({ ...proposed, markdown: "different" }),
    /generatedHash does not match/,
  );
});

test("first safe page commit activates output and advances the manifest", async (t) => {
  const root = await temporaryStorage(t);
  const proposed = candidate("# First\n");

  const result = await legacyCommitter().commit({ storageRoot: root, candidate: proposed });

  assert.equal(result.status, "committed");
  assert.equal(await fs.readFile(path.join(root, proposed.targetRelativePath), "utf8"), proposed.markdown);
  const entry = entryFrom(await readManifest(root));
  assert.match(entry.ownershipId, /^[0-9a-f-]{36}$/);
  assert.deepEqual(entry, {
    projectId: proposed.projectId,
    pageId: proposed.pageId,
    ownershipId: entry.ownershipId,
    targetRelativePath: proposed.targetRelativePath,
    generatedHash: proposed.generatedHash,
    sourceMap: proposed.sourceMap,
  });
});

test("normal replacement succeeds when the active hash matches the manifest", async (t) => {
  const root = await temporaryStorage(t);
  const committer = legacyCommitter();
  const first = candidate("# First\n");
  const second = candidate("# Second\n");
  await committer.commit({ storageRoot: root, candidate: first });

  const result = await committer.commit({ storageRoot: root, candidate: second });

  assert.equal(result.status, "committed");
  assert.equal(await fs.readFile(path.join(root, second.targetRelativePath), "utf8"), second.markdown);
  assert.equal(entryFrom(await readManifest(root)).generatedHash, second.generatedHash);
});

test("unexpected local edits block replacement and do not advance the manifest", async (t) => {
  const root = await temporaryStorage(t);
  const committer = legacyCommitter();
  const first = candidate("# Generated\n");
  const second = candidate("# Replacement\n");
  const target = path.join(root, first.targetRelativePath);
  await committer.commit({ storageRoot: root, candidate: first });
  await fs.writeFile(target, "# User edit\n", "utf8");

  const result = await committer.commit({ storageRoot: root, candidate: second });

  assert.equal(result.status, "conflict");
  assert.equal(result.reason, "unexpected_local_edit");
  assert.equal(await fs.readFile(target, "utf8"), "# User edit\n");
  assert.equal(entryFrom(await readManifest(root)).generatedHash, first.generatedHash);
});

test("a local edit made during staging blocks activation", async (t) => {
  const root = await temporaryStorage(t);
  const first = candidate("# Generated\n");
  const second = candidate("# Replacement\n");
  await legacyCommitter().commit({ storageRoot: root, candidate: first });
  const resolvedRoot = await fs.realpath(root);
  const target = path.join(resolvedRoot, first.targetRelativePath);
  const intentPath = path.join(resolvedRoot, ".docnest", "page-commit-intent.json");
  let editInjected = false;

  const editingFileSystem = {
    ...fs,
    async rename(source, destination) {
      await fs.rename(source, destination);
      if (!editInjected && destination === intentPath) {
        editInjected = true;
        await fs.writeFile(target, "# Late user edit\n", "utf8");
      }
    },
  };

  const result = await legacyCommitter({ fileSystem: editingFileSystem })
    .commit({ storageRoot: root, candidate: second });

  assert.equal(result.status, "conflict");
  assert.equal(result.reason, "unexpected_local_edit");
  assert.equal(await fs.readFile(target, "utf8"), "# Late user edit\n");
  assert.equal(entryFrom(await readManifest(root)).generatedHash, first.generatedHash);
});

test("a failed staged write preserves the previous active file and manifest", async (t) => {
  const root = await temporaryStorage(t);
  const first = candidate("# First\n");
  const second = candidate("# Second\n");
  await legacyCommitter().commit({ storageRoot: root, candidate: first });

  const failingFileSystem = {
    ...fs,
    async open(filePath, ...args) {
      if (path.basename(filePath).includes(".docnest-stage-")) {
        const error = new Error("synthetic staged write failure");
        error.code = "EIO";
        throw error;
      }
      return fs.open(filePath, ...args);
    },
  };

  await assert.rejects(
    legacyCommitter({ fileSystem: failingFileSystem }).commit({ storageRoot: root, candidate: second }),
    /synthetic staged write failure/,
  );
  assert.equal(await fs.readFile(path.join(root, first.targetRelativePath), "utf8"), first.markdown);
  assert.equal(entryFrom(await readManifest(root)).generatedHash, first.generatedHash);
});

test("an activation failure before rename preserves the previous committed state", async (t) => {
  const root = await temporaryStorage(t);
  const first = candidate("# First\n");
  const second = candidate("# Second\n");
  await legacyCommitter().commit({ storageRoot: root, candidate: first });
  const target = path.join(await fs.realpath(root), second.targetRelativePath);

  const failingFileSystem = {
    ...fs,
    async rename(source, destination) {
      if (path.basename(source).includes(".docnest-stage-") && destination === target) {
        const error = new Error("synthetic activation failure");
        error.code = "EIO";
        throw error;
      }
      return fs.rename(source, destination);
    },
  };

  await assert.rejects(
    legacyCommitter({ fileSystem: failingFileSystem }).commit({ storageRoot: root, candidate: second }),
    (error) => error.code === "ACTIVATION_FAILED",
  );
  assert.equal(await fs.readFile(target, "utf8"), first.markdown);
  assert.equal(entryFrom(await readManifest(root)).generatedHash, first.generatedHash);
});

test("an ambiguous activation is reconciled when rename completed before reporting failure", async (t) => {
  const root = await temporaryStorage(t);
  const first = candidate("# First\n");
  const second = candidate("# Second\n");
  await legacyCommitter().commit({ storageRoot: root, candidate: first });
  const target = path.join(await fs.realpath(root), second.targetRelativePath);
  let injected = false;

  const ambiguousFileSystem = {
    ...fs,
    async rename(source, destination) {
      if (!injected && path.basename(source).includes(".docnest-stage-") && destination === target) {
        injected = true;
        await fs.rename(source, destination);
        const error = new Error("synthetic post-rename interruption");
        error.code = "EIO";
        throw error;
      }
      return fs.rename(source, destination);
    },
  };

  const result = await legacyCommitter({ fileSystem: ambiguousFileSystem })
    .commit({ storageRoot: root, candidate: second });

  assert.equal(result.status, "committed");
  assert.equal(result.recovered, true);
  assert.equal(await fs.readFile(target, "utf8"), second.markdown);
  assert.equal(entryFrom(await readManifest(root)).generatedHash, second.generatedHash);
});

test("manifest activation occurs only after page activation", async (t) => {
  const root = await temporaryStorage(t);
  const proposed = candidate("# Ordered\n");
  const resolvedRoot = await fs.realpath(root);
  const target = path.join(resolvedRoot, proposed.targetRelativePath);
  const manifestPath = path.join(resolvedRoot, ".docnest", "manifest.json");
  const activations = [];
  const recordingFileSystem = {
    ...fs,
    async rename(source, destination) {
      if (destination === target) activations.push("page");
      if (destination === manifestPath) activations.push("manifest");
      return fs.rename(source, destination);
    },
  };

  await legacyCommitter({ fileSystem: recordingFileSystem })
    .commit({ storageRoot: root, candidate: proposed });

  assert.deepEqual(activations, ["page", "manifest"]);
});

test("unmanaged neighboring files remain untouched", async (t) => {
  const root = await temporaryStorage(t);
  const proposed = candidate("# Managed\n");
  const neighbor = path.join(root, "pages", "one", "notes.txt");
  await fs.mkdir(path.dirname(neighbor), { recursive: true });
  await fs.writeFile(neighbor, "keep me", "utf8");

  await legacyCommitter().commit({ storageRoot: root, candidate: proposed });

  assert.equal(await fs.readFile(neighbor, "utf8"), "keep me");
});

test("a pre-existing unmanaged target is never claimed by a first commit", async (t) => {
  const root = await temporaryStorage(t);
  const proposed = candidate("# Generated\n");
  const target = path.join(root, proposed.targetRelativePath);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, "# Existing local file\n", "utf8");

  const result = await legacyCommitter().commit({ storageRoot: root, candidate: proposed });

  assert.equal(result.status, "conflict");
  assert.equal(result.reason, "unexpected_local_edit");
  assert.equal(await fs.readFile(target, "utf8"), "# Existing local file\n");
  await assert.rejects(fs.access(path.join(root, ".docnest", "manifest.json")));
});

test("a staging-name collision does not delete the pre-existing file", async (t) => {
  const root = await temporaryStorage(t);
  const proposed = candidate("# Generated\n");
  const targetDirectory = path.join(root, path.dirname(proposed.targetRelativePath));
  const collision = path.join(
    targetDirectory,
    `.${path.basename(proposed.targetRelativePath)}.docnest-stage-fixed-id`,
  );
  await fs.mkdir(targetDirectory, { recursive: true });
  await fs.writeFile(collision, "unmanaged", "utf8");

  await assert.rejects(
    legacyCommitter({ randomId: () => "fixed-id" })
      .commit({ storageRoot: root, candidate: proposed }),
    (error) => error.code === "EEXIST",
  );
  assert.equal(await fs.readFile(collision, "utf8"), "unmanaged");
});

test("recovery recognizes activated generated output instead of reporting a local edit", async (t) => {
  const root = await temporaryStorage(t);
  const first = candidate("# First\n");
  const second = candidate("# Second\n");
  await legacyCommitter().commit({ storageRoot: root, candidate: first });
  const manifestPath = path.join(await fs.realpath(root), ".docnest", "manifest.json");
  let failManifestOnce = true;

  const interruptedFileSystem = {
    ...fs,
    async rename(source, destination) {
      if (failManifestOnce && destination === manifestPath) {
        failManifestOnce = false;
        const error = new Error("synthetic manifest activation failure");
        error.code = "EIO";
        throw error;
      }
      return fs.rename(source, destination);
    },
  };

  await assert.rejects(
    legacyCommitter({ fileSystem: interruptedFileSystem })
      .commit({ storageRoot: root, candidate: second }),
    (error) => error.code === "COMMIT_INTERRUPTED",
  );
  assert.equal(entryFrom(await readManifest(root)).generatedHash, first.generatedHash);
  assert.deepEqual(entryFrom(await readManifest(root)).sourceMap, first.sourceMap);
  assert.equal(await fs.readFile(path.join(root, second.targetRelativePath), "utf8"), second.markdown);

  const result = await legacyCommitter().commit({ storageRoot: root, candidate: second });

  assert.equal(result.status, "unchanged");
  assert.equal(entryFrom(await readManifest(root)).generatedHash, second.generatedHash);
  assert.deepEqual(entryFrom(await readManifest(root)).sourceMap, second.sourceMap);
});

test("an unavailable storage root is not recreated", async (t) => {
  const parent = await temporaryStorage(t);
  const missingRoot = path.join(parent, "missing-volume");

  await assert.rejects(
    legacyCommitter().commit({ storageRoot: missingRoot, candidate: candidate("# Page\n") }),
    (error) => error.code === "STORAGE_UNAVAILABLE",
  );
  await assert.rejects(fs.access(missingRoot));
});
