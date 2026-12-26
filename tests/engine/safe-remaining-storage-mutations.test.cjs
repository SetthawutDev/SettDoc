/*
 * Purpose: Checks safe remaining storage mutations behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */

const { nativeHelperSources } = require("../../packages/platform-macos/src/native-helper-sources.cjs");
const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { after, before, test } = require("node:test");
const { promisify } = require("node:util");

const { createAssetCandidate } = require("../../packages/sync-core/src/asset-candidate.cjs");
const { planPageAssets } = require("../../packages/sync-core/src/asset-planner.cjs");
const { convertPageToCandidate } = require("../../packages/sync-core/src/markdown-converter.cjs");
const {
  CONFLICT_ACTIONS,
  ConflictResolver,
} = require("../../packages/sync-core/src/conflict-resolver.cjs");
const {
  MAX_SAFE_FILESYSTEM_OUTPUT_BYTES,
  createSafeFilesystemCommandExecutor,
} = require("../../packages/platform-macos/src/safe-filesystem-command-executor.cjs");
const { MacOSSafeFilesystem } = require("../../packages/platform-macos/src/safe-filesystem.cjs");
const { SafePageCommitter } = require("../../packages/storage/src/safe-page-commit.cjs");
const { SyncProjectStorage } = require("../../packages/storage/src/sync-project-storage.cjs");

const execFileAsync = promisify(execFile);
const PROJECT_ID = "project-1";
const ROOT_ID = "root";
const CHILD_ID = "child";
const FULL_TIME = "2026-09-25T13:00:00.000Z";
const nativeSourcePath = path.resolve(
  __dirname,
  "../../packages/platform-macos/native/docnest-safe-filesystem.c",
);
let buildDirectory;
let helperExecutable;

before(async () => {
  buildDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-12c-native-build-"));
  helperExecutable = path.join(buildDirectory, "docnest-safe-filesystem");
  await execFileAsync("/usr/bin/xcrun", [
    "clang", "-std=c11", "-Wall", "-Wextra", "-Werror", "-Wpedantic", "-Wconversion",
    "-Wshadow", "-Wformat=2", "-Wstrict-prototypes", "-Wmissing-prototypes",
    ...nativeHelperSources(nativeSourcePath), "-o", helperExecutable,
  ], { encoding: "utf8", maxBuffer: MAX_SAFE_FILESYSTEM_OUTPUT_BYTES, shell: false });
});

after(async () => {
  if (buildDirectory) await fs.rm(buildDirectory, { recursive: true, force: true });
});

async function temporaryStorage(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "docnest-12c-")));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

function nativeSafeFilesystem(root) {
  return new MacOSSafeFilesystem({
    rootPath: root,
    helperExecutable,
    executor: createSafeFilesystemCommandExecutor(helperExecutable),
  });
}

function wrappedSafeFilesystem(native, overrides = {}) {
  return {
    inspectEntry: native.inspectEntry.bind(native),
    publishExclusive: overrides.publishExclusive || native.publishExclusive.bind(native),
    exchangeEntries: overrides.exchangeEntries || native.exchangeEntries.bind(native),
    moveExclusive: overrides.moveExclusive || native.moveExclusive.bind(native),
  };
}

function committerFor(root, options = {}) {
  const native = nativeSafeFilesystem(root);
  return {
    native,
    committer: new SafePageCommitter({
      safeFilesystemFactory: async () => wrappedSafeFilesystem(native, options.safeFilesystem),
      ...(options.checkpoint ? { safeCommitCheckpoint: options.checkpoint } : {}),
    }),
  };
}

function page(pageId, title, withAsset = false, version = "v1") {
  return {
    pageId,
    title,
    blocks: [
      { id: `${pageId}-text`, type: "paragraph", richText: [{ text: `${title}:${version}` }], children: [] },
      ...(withAsset ? [{
        id: `${pageId}-image`,
        type: "image",
        assetReference: { referenceId: `${pageId}-asset`, name: "image.png" },
        caption: [],
        children: [],
      }] : []),
    ],
  };
}

function bundle(input, targetRelativePath, version = "v1") {
  const assetPlan = planPageAssets({ page: input, pageRelativeMarkdownPath: targetRelativePath });
  const candidate = convertPageToCandidate({
    projectId: PROJECT_ID,
    targetRelativePath,
    page: input,
    referenceContext: { assetTargets: assetPlan.assetTargets },
  });
  const assetCandidates = assetPlan.assets.map((asset) => createAssetCandidate({
    referenceId: asset.referenceId,
    sourceBlockId: asset.sourceBlockId,
    targetRelativePath: asset.targetRelativePath,
    bytes: Buffer.from(`${version}:${asset.referenceId}`),
  }));
  return { candidate, assetPlan, assetCandidates };
}

async function commit(committer, root, value) {
  return committer.commitBundle({ storageRoot: root, ...value });
}

async function manifest(root) {
  return JSON.parse(await fs.readFile(path.join(root, ".docnest", "manifest.json"), "utf8"));
}

function entry(value, pageId = CHILD_ID) {
  return value.pages.find((item) => item.projectId === PROJECT_ID && item.pageId === pageId);
}

async function seedChild(t) {
  const root = await temporaryStorage(t);
  const { committer } = committerFor(root);
  const rootBundle = bundle(page(ROOT_ID, "Root"), "index.md");
  const childBundle = bundle(page(CHILD_ID, "Child", true), "Child/index.md");
  await commit(committer, root, rootBundle);
  await commit(committer, root, childBundle);
  return { root, committer, rootBundle, childBundle, childEntry: entry(await manifest(root)) };
}

async function authorizeRemoval(state, generation = 1) {
  const storage = new SyncProjectStorage({ committer: state.committer });
  await storage.saveProjectState({
    storageRoot: state.root,
    project: {
      projectId: PROJECT_ID,
      rootPageId: ROOT_ID,
      authoritativeHierarchy: [{ pageId: ROOT_ID, parentPageId: null, title: "Root" }],
      content: [
        { pageId: ROOT_ID, revision: "root-r1", pageReferenceIds: [] },
        { pageId: CHILD_ID, revision: "child-r1", pageReferenceIds: [] },
      ],
      lastSuccessfulSyncAt: FULL_TIME,
      lastHierarchyDiscovery: { completedAt: FULL_TIME, complete: true },
      lastFullReconciliationAt: FULL_TIME,
      fullReconciliationGeneration: generation,
    },
  });
  state.childEntry = entry(await manifest(state.root));
  return {
    projectId: PROJECT_ID,
    pageId: CHILD_ID,
    priorManagedPath: state.childEntry.targetRelativePath,
    priorCommitted: {
      generatedHash: state.childEntry.generatedHash,
      ownershipId: state.childEntry.ownershipId,
      validAtRunStart: true,
      assets: state.childEntry.assets || [],
    },
    evidence: {
      mode: "full",
      rootPageId: ROOT_ID,
      completedAt: FULL_TIME,
      hierarchyComplete: true,
      generation,
    },
  };
}

test("12C production relocation and removal require SafeFilesystem before mutation", async (t) => {
  const state = await seedChild(t);
  const before = await fs.readFile(path.join(state.root, state.childEntry.targetRelativePath));
  await assert.rejects(
    new SafePageCommitter().relocatePage({
      storageRoot: state.root,
      projectId: PROJECT_ID,
      pageId: CHILD_ID,
      targetRelativePath: "Moved/index.md",
    }),
    (error) => error.code === "SAFE_FILESYSTEM_REQUIRED",
  );
  assert.deepEqual(await fs.readFile(path.join(state.root, state.childEntry.targetRelativePath)), before);
});

test("12C relocation moves the complete managed bundle with identity-proven moves", async (t) => {
  const state = await seedChild(t);
  const priorPage = await fs.readFile(path.join(state.root, state.childEntry.targetRelativePath));
  const priorAsset = await fs.readFile(path.join(state.root, state.childEntry.assets[0].targetRelativePath));

  const result = await state.committer.relocatePage({
    storageRoot: state.root,
    projectId: PROJECT_ID,
    pageId: CHILD_ID,
    targetRelativePath: "Moved/index.md",
  });

  assert.equal(result.status, "committed");
  const current = entry(await manifest(state.root));
  assert.equal(current.targetRelativePath, "Moved/index.md");
  assert.deepEqual(await fs.readFile(path.join(state.root, current.targetRelativePath)), priorPage);
  assert.deepEqual(await fs.readFile(path.join(state.root, current.assets[0].targetRelativePath)), priorAsset);
  await assert.rejects(fs.access(path.join(state.root, state.childEntry.targetRelativePath)));
});

test("12C UNKNOWN relocation reconciles applied exactly once", async (t) => {
  const state = await seedChild(t);
  const native = nativeSafeFilesystem(state.root);
  const calls = new Map();
  const committer = new SafePageCommitter({
    safeFilesystemFactory: async () => wrappedSafeFilesystem(native, {
      async moveExclusive(source, destination) {
        calls.set(source, (calls.get(source) || 0) + 1);
        await native.moveExclusive(source, destination);
        throw Object.assign(new Error("unknown relocation outcome"), {
          mutationState: "unknown",
          durability: "unknown",
        });
      },
    }),
  });

  const result = await committer.relocatePage({
    storageRoot: state.root,
    projectId: PROJECT_ID,
    pageId: CHILD_ID,
    targetRelativePath: "Moved/index.md",
  });

  assert.equal(result.status, "committed");
  assert.ok([...calls.values()].every((count) => count === 1));
});

test("12C same-byte identity replacement in the move window fails closed", async (t) => {
  const state = await seedChild(t);
  const native = nativeSafeFilesystem(state.root);
  let intervened = false;
  const committer = new SafePageCommitter({
    safeFilesystemFactory: async () => wrappedSafeFilesystem(native, {
      async moveExclusive(source, destination) {
        if (!intervened && source === state.childEntry.targetRelativePath) {
          intervened = true;
          const absolute = path.join(state.root, source);
          const bytes = await fs.readFile(absolute);
          await fs.rename(absolute, `${absolute}.user-preserved`);
          await fs.writeFile(absolute, bytes);
        }
        return native.moveExclusive(source, destination);
      },
    }),
  });

  const result = await committer.relocatePage({
    storageRoot: state.root,
    projectId: PROJECT_ID,
    pageId: CHILD_ID,
    targetRelativePath: "Moved/index.md",
  });

  assert.equal(result.status, "conflict");
  assert.equal(result.reason, "ambiguous_managed_mutation");
  await fs.access(path.join(state.root, `${state.childEntry.targetRelativePath}.user-preserved`));
  assert.equal(entry(await manifest(state.root)).targetRelativePath, state.childEntry.targetRelativePath);
});

test("12C removal captures all managed bytes in quarantine before manifest removal", async (t) => {
  const state = await seedChild(t);
  const candidate = await authorizeRemoval(state);
  const pageBytes = await fs.readFile(path.join(state.root, state.childEntry.targetRelativePath));
  const assetBytes = await fs.readFile(path.join(state.root, state.childEntry.assets[0].targetRelativePath));

  const result = await state.committer.removeManagedPage({ storageRoot: state.root, candidate });

  assert.equal(result.status, "removed");
  assert.equal(entry(await manifest(state.root)), undefined);
  const quarantineNames = await fs.readdir(path.join(state.root, ".docnest", "quarantine"));
  const captures = quarantineNames.filter((name) =>
    new RegExp(`^${result.transactionId}-\\d{4}-`).test(name));
  assert.equal(captures.length, 2);
  const capturedBytes = await Promise.all(captures.map((name) =>
    fs.readFile(path.join(state.root, ".docnest", "quarantine", name))));
  assert.ok(capturedBytes.some((bytes) => bytes.equals(pageBytes)));
  assert.ok(capturedBytes.some((bytes) => bytes.equals(assetBytes)));
});

test("12C stale reconciliation generation cannot start removal", async (t) => {
  const state = await seedChild(t);
  const candidate = await authorizeRemoval(state);
  candidate.evidence.generation = 2;

  const result = await state.committer.removeManagedPage({ storageRoot: state.root, candidate });

  assert.equal(result.status, "stale_evidence");
  await fs.access(path.join(state.root, state.childEntry.targetRelativePath));
});

test("12C UNKNOWN removal reconciles forward once and retains quarantine", async (t) => {
  const state = await seedChild(t);
  const candidate = await authorizeRemoval(state);
  const native = nativeSafeFilesystem(state.root);
  const calls = new Map();
  const committer = new SafePageCommitter({
    safeFilesystemFactory: async () => wrappedSafeFilesystem(native, {
      async moveExclusive(source, destination) {
        calls.set(source, (calls.get(source) || 0) + 1);
        await native.moveExclusive(source, destination);
        throw Object.assign(new Error("unknown removal outcome"), {
          mutationState: "unknown",
          durability: "unknown",
        });
      },
    }),
  });

  const result = await committer.removeManagedPage({ storageRoot: state.root, candidate });

  assert.equal(result.status, "removed");
  assert.ok([...calls.values()].every((count) => count === 1));
  const captures = (await fs.readdir(path.join(state.root, ".docnest", "quarantine")))
    .filter((name) => new RegExp(`^${result.transactionId}-\\d{4}-`).test(name));
  assert.equal(captures.length, 2);
});

test("12C restart recovers a proven removal move without replaying it", async (t) => {
  const state = await seedChild(t);
  const candidate = await authorizeRemoval(state);
  const native = nativeSafeFilesystem(state.root);
  const calls = new Map();
  const safeFilesystem = wrappedSafeFilesystem(native, {
    async moveExclusive(source, destination) {
      calls.set(source, (calls.get(source) || 0) + 1);
      return native.moveExclusive(source, destination);
    },
  });
  let stopped = false;
  const interrupted = new SafePageCommitter({
    safeFilesystemFactory: async () => safeFilesystem,
    safeCommitCheckpoint: async (name, context) => {
      if (!stopped && name === "after_managed_mutation" && context.participantIndex === 0) {
        stopped = true;
        throw new Error("synthetic process stop");
      }
    },
  });
  await assert.rejects(
    interrupted.removeManagedPage({ storageRoot: state.root, candidate }),
    /synthetic process stop/,
  );

  const recovery = await new SafePageCommitter({
    safeFilesystemFactory: async () => safeFilesystem,
  }).recover(state.root);

  assert.equal(recovery.status, "recovered");
  assert.equal(calls.get(state.childEntry.targetRelativePath), 1);
  assert.equal(entry(await manifest(state.root)), undefined);
});

test("12C Replace Latest uses the safe bundle transaction and captures local bytes", async (t) => {
  const state = await seedChild(t);
  const localBytes = Buffer.from("# local user edit\n");
  await fs.writeFile(path.join(state.root, state.childEntry.targetRelativePath), localBytes);
  await state.committer.recordConflict({
    storageRoot: state.root,
    projectId: PROJECT_ID,
    pageId: CHILD_ID,
  });
  const conflicted = entry(await manifest(state.root));
  const latest = bundle(page(CHILD_ID, "Child", true, "v2"), "Child/index.md", "v2");

  const result = await state.committer.replaceConflictBundle({
    storageRoot: state.root,
    decision: { projectId: PROJECT_ID, pageId: CHILD_ID, conflict: conflicted.conflict },
    ...latest,
  });

  assert.equal(result.status, "committed");
  assert.equal(entry(await manifest(state.root)).conflict, undefined);
  const names = await fs.readdir(path.join(state.root, ".docnest", "quarantine"));
  const captured = await Promise.all(names.filter((name) => name.startsWith(`${result.transactionId}-`))
    .map((name) => fs.readFile(path.join(state.root, ".docnest", "quarantine", name))));
  assert.ok(captured.some((bytes) => bytes.equals(localBytes)));
});

test("12C Replace Latest fails closed when revision goes stale before commit", async () => {
  const conflict = {
    state: "unresolved",
    ownershipId: "ownership-1",
    generatedHash: "a".repeat(64),
    observedLocalHash: "b".repeat(64),
    observedAssets: [],
  };
  let metadataCalls = 0;
  let replaceCalls = 0;
  const resolver = new ConflictResolver({
    reader: {
      async retrievePage() {
        metadataCalls += 1;
        return { id: CHILD_ID, last_edited_time: metadataCalls < 3 ? "r2" : "r3" };
      },
      async readPage() {
        return page(CHILD_ID, "Latest", false, "v2");
      },
    },
    assetRetriever: { async retrieve() { throw new Error("no assets expected"); } },
    storage: {
      async load() {
        return {
          status: "ready",
          pages: [{
            valid: true,
            entry: {
              projectId: PROJECT_ID,
              pageId: CHILD_ID,
              targetRelativePath: "Child/index.md",
              conflict,
            },
          }],
          project: { authoritativeHierarchy: [] },
        };
      },
      async replaceConflictBundle() {
        replaceCalls += 1;
        return { status: "committed" };
      },
    },
  });

  const result = await resolver.resolve({
    action: CONFLICT_ACTIONS.REPLACE_LATEST,
    projectId: PROJECT_ID,
    rootPageId: ROOT_ID,
    pageId: CHILD_ID,
    storageRoot: "/unused-by-fake-storage",
    conflict,
  });

  assert.equal(result.status, "failed");
  assert.equal(result.category, "remote_changed_during_resolution");
  assert.equal(metadataCalls, 3);
  assert.equal(replaceCalls, 0);
});
