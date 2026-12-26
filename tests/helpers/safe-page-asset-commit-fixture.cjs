/*
 * Purpose: Provides per-worker setup, live hook-owned resources, and shared fixture utilities for the related split behavior suites.
 * Used by:
 *   - tests/engine/safe-page-asset-commit.core.test.cjs
 *   - tests/engine/safe-page-asset-commit.paths.test.cjs
 *   - tests/engine/safe-page-asset-commit.recovery.test.cjs
 *   - tests/engine/safe-page-asset-commit.test.cjs
 */
const test = require("node:test");

const assert = require("node:assert/strict");

const { createHash } = require("node:crypto");

const fs = require("node:fs/promises");

const os = require("node:os");

const path = require("node:path");


const { planPageAssets } = require("../../packages/sync-core/src/asset-planner.cjs");

const { createAssetCandidate } = require("../../packages/sync-core/src/asset-candidate.cjs");

const { convertPageToCandidate } = require("../../packages/sync-core/src/markdown-converter.cjs");

const {
  SafePageCommitter,
  createLegacyUnsafePageAssetBundleCommitterForTests,
} = require("../../packages/storage/src/safe-page-commit.cjs");


function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}


async function temporaryStorage(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-page-asset-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}


function assetBlock(type, id, name, label = name) {
  return {
    id,
    type,
    assetReference: { referenceId: `reference-${id}`, name },
    caption: label ? [{ text: label }] : [],
  };
}


function makeBundle(options = {}) {
  const blocks = options.blocks || [assetBlock("image", "diagram", "diagram.png", "Diagram")];
  const page = {
    pageId: "page-1",
    title: options.title || "Architecture",
    blocks,
  };
  const targetRelativePath = "Architecture/index.md";
  const assetPlan = planPageAssets({ page, pageRelativeMarkdownPath: targetRelativePath });
  const candidate = convertPageToCandidate({
    projectId: "project-1",
    targetRelativePath,
    page,
    referenceContext: { assetTargets: assetPlan.assetTargets },
  });
  const include = options.includeReferences === undefined
    ? new Set(assetPlan.assets.map((asset) => asset.referenceId))
    : new Set(options.includeReferences);
  const assetCandidates = assetPlan.assets
    .filter((asset) => include.has(asset.referenceId))
    .map((asset) => createAssetCandidate({
      referenceId: asset.referenceId,
      sourceBlockId: asset.sourceBlockId,
      targetRelativePath: asset.targetRelativePath,
      bytes: Buffer.from(options.bytes?.[asset.referenceId] || `bytes:${asset.referenceId}`),
    }));
  return { candidate, assetPlan, assetCandidates };
}


async function commitBundle(
  root,
  bundle,
  committer = createLegacyUnsafePageAssetBundleCommitterForTests(),
) {
  return committer.commitBundle({ storageRoot: root, ...bundle });
}


async function readManifest(root) {
  return JSON.parse(await fs.readFile(path.join(root, ".docnest", "manifest.json"), "utf8"));
}


function manifestEntry(manifest) {
  return manifest.pages.find((entry) => entry.projectId === "project-1" && entry.pageId === "page-1");
}


async function readBundleState(root, bundle) {
  const markdown = await fs.readFile(path.join(root, bundle.candidate.targetRelativePath), "utf8");
  const assets = Object.create(null);
  for (const asset of bundle.assetPlan.assets) {
    assets[asset.referenceId] = await fs.readFile(path.join(root, asset.targetRelativePath));
  }
  return { markdown, assets, manifest: await readManifest(root) };
}


async function interruptAtManifest(root, bundle) {
  const manifestPath = path.join(await fs.realpath(root), ".docnest", "manifest.json");
  let failed = false;
  const failingFs = {
    ...fs,
    async rename(source, destination) {
      if (!failed && destination === manifestPath) {
        failed = true;
        throw Object.assign(new Error("synthetic manifest failure"), { code: "EIO" });
      }
      return fs.rename(source, destination);
    },
  };
  await assert.rejects(
    commitBundle(
      root,
      bundle,
      createLegacyUnsafePageAssetBundleCommitterForTests({ fileSystem: failingFs }),
    ),
    (error) => error.code === "COMMIT_INTERRUPTED",
  );
}
// Getters retain live hook-owned resources; each test worker has its own fixture module.
Object.defineProperties(module.exports, {
  test: { enumerable: true, get: () => test },
  assert: { enumerable: true, get: () => assert },
  createHash: { enumerable: true, get: () => createHash },
  fs: { enumerable: true, get: () => fs },
  os: { enumerable: true, get: () => os },
  path: { enumerable: true, get: () => path },
  planPageAssets: { enumerable: true, get: () => planPageAssets },
  createAssetCandidate: { enumerable: true, get: () => createAssetCandidate },
  convertPageToCandidate: { enumerable: true, get: () => convertPageToCandidate },
  SafePageCommitter: { enumerable: true, get: () => SafePageCommitter },
  createLegacyUnsafePageAssetBundleCommitterForTests: { enumerable: true, get: () => createLegacyUnsafePageAssetBundleCommitterForTests },
  sha256: { enumerable: true, get: () => sha256 },
  temporaryStorage: { enumerable: true, get: () => temporaryStorage },
  assetBlock: { enumerable: true, get: () => assetBlock },
  makeBundle: { enumerable: true, get: () => makeBundle },
  commitBundle: { enumerable: true, get: () => commitBundle },
  readManifest: { enumerable: true, get: () => readManifest },
  manifestEntry: { enumerable: true, get: () => manifestEntry },
  readBundleState: { enumerable: true, get: () => readBundleState },
  interruptAtManifest: { enumerable: true, get: () => interruptAtManifest },
});
