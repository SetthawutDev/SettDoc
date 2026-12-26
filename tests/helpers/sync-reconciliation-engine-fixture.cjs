/*
 * Purpose: Provides per-worker setup, live hook-owned resources, and shared fixture utilities for the related split behavior suites.
 * Used by:
 *   - tests/engine/sync-reconciliation-engine.core.test.cjs
 *   - tests/engine/sync-reconciliation-engine.discovery.test.cjs
 *   - tests/engine/sync-reconciliation-engine.paths.test.cjs
 *   - tests/engine/sync-reconciliation-engine.recovery.test.cjs
 *   - tests/engine/sync-reconciliation-engine.test.cjs
 */
const test = require("node:test");

const assert = require("node:assert/strict");

const { createHash } = require("node:crypto");

const fs = require("node:fs/promises");

const os = require("node:os");

const path = require("node:path");


const { SyncEngine, SYNC_MODES } = require("../../packages/sync-core/src/sync-engine.cjs");

const { createNormalizedPage } = require("../../packages/sync-core/src/normalized-page.cjs");

const { planHierarchyPaths } = require("../../packages/sync-core/src/hierarchy-path-planner.cjs");

const { planPageAssets } = require("../../packages/sync-core/src/asset-planner.cjs");

const { createAssetCandidate } = require("../../packages/sync-core/src/asset-candidate.cjs");

const { convertPageToCandidate } = require("../../packages/sync-core/src/markdown-converter.cjs");

const { AssetRetriever } = require("../../packages/sync-core/src/asset-retriever.cjs");


const { createCommitter, createStorage } = require("./native-storage.cjs");


const PROJECT_ID = "project-1";

const ROOT_ID = "root";

const FIXED_TIME = "2026-09-25T12:00:00.000Z";

const UPDATED_TIME = "2026-09-25T13:00:00.000Z";


async function temporaryStorage(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-sync-engine-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}


function hierarchy(...pages) {
  return pages.length > 0 ? pages : [{ pageId: ROOT_ID, parentPageId: null, title: "Project" }];
}


function paragraph(id, text) {
  return { id, type: "paragraph", richText: [{ text }], children: [] };
}


function pageReference(id, targetPageId, label = "Page") {
  return { id, type: "page_reference", targetPageId, label, children: [] };
}


function image(id, name = "diagram.png") {
  return {
    id,
    type: "image",
    assetReference: { referenceId: id, name },
    caption: [{ text: "Diagram" }],
    children: [],
  };
}


function page(pageId, title, revision, blocks = [paragraph(`block-${pageId}`, title)]) {
  return createNormalizedPage({ pageId, title, blocks });
}


function pageRecord(pageId, title, revision, blocks) {
  return { normalized: page(pageId, title, revision, blocks), revision };
}


function canceledError() {
  return Object.assign(new Error("Canceled."), { code: "canceled" });
}


function fakeReader(records, options = {}) {
  const calls = { metadata: [], content: [] };
  const reader = {
    calls,
    async retrievePage(pageId, signal) {
      calls.metadata.push(pageId);
      if (signal?.aborted) throw canceledError();
      if (options.metadataErrors?.has(pageId)) throw options.metadataErrors.get(pageId);
      if (options.onMetadata) await options.onMetadata(pageId, signal);
      const record = records.get(pageId);
      if (!record) throw Object.assign(new Error("Missing."), { code: "inaccessible" });
      return { id: pageId, last_edited_time: record.revision };
    },
    async readPage(pageId, { signal } = {}) {
      calls.content.push(pageId);
      if (signal?.aborted) throw canceledError();
      if (options.contentErrors?.has(pageId)) throw options.contentErrors.get(pageId);
      const record = records.get(pageId);
      if (!record) throw Object.assign(new Error("Missing."), { code: "inaccessible" });
      return record.normalized;
    },
  };
  return reader;
}


function fakeDiscovery(nodes, options = {}) {
  const failures = options.failures || [];
  return {
    calls: 0,
    async discover(rootPageId, { signal } = {}) {
      this.calls += 1;
      if (options.onDiscover) await options.onDiscover(signal);
      return {
        rootPageId,
        nodes,
        complete: options.complete !== false,
        failures,
      };
    },
  };
}


function fakeAssets(options = {}) {
  const calls = [];
  return {
    calls,
    async retrieve(asset, { signal } = {}) {
      calls.push(asset.referenceId);
      if (signal?.aborted) throw canceledError();
      if (options.fail?.has(asset.referenceId)) {
        throw Object.assign(new Error("Asset failed."), { code: "retrieval_failed" });
      }
      return createAssetCandidate({
        referenceId: asset.referenceId,
        sourceBlockId: asset.sourceBlockId,
        targetRelativePath: asset.targetRelativePath,
        bytes: Buffer.from(`asset:${asset.referenceId}:${options.suffix || "v1"}`),
      });
    },
  };
}


function engineFor({ reader, discovery, assets, storage, clock = () => FIXED_TIME }) {
  return new SyncEngine({
    reader,
    hierarchyDiscovery: discovery,
    assetRetriever: assets || fakeAssets(),
    storage: storage || createStorage(),
    clock,
  });
}


async function seedProject(root, nodes, records, options = {}) {
  const storage = options.storage || createStorage();
  const plan = planHierarchyPaths({ pages: nodes });
  const content = [];
  for (const planned of plan.pages) {
    if (options.skip?.has(planned.pageId)) continue;
    const record = records.get(planned.pageId);
    const assetPlan = planPageAssets({
      page: record.normalized,
      pageRelativeMarkdownPath: planned.relativeMarkdownPath,
    });
    const candidate = convertPageToCandidate({
      projectId: PROJECT_ID,
      targetRelativePath: planned.relativeMarkdownPath,
      page: record.normalized,
      referenceContext: { pageTargets: plan.pageTargets, assetTargets: assetPlan.assetTargets },
    });
    const assetCandidates = assetPlan.assets.map((asset) => createAssetCandidate({
      referenceId: asset.referenceId,
      sourceBlockId: asset.sourceBlockId,
      targetRelativePath: asset.targetRelativePath,
      bytes: Buffer.from(`asset:${asset.referenceId}:seed`),
    }));
    await storage.commitBundle({ storageRoot: root, candidate, assetPlan, assetCandidates });
    content.push({
      pageId: planned.pageId,
      revision: record.revision,
      pageReferenceIds: collectReferences(record.normalized.blocks),
    });
  }
  await storage.saveProjectState({
    storageRoot: root,
    project: {
      projectId: PROJECT_ID,
      rootPageId: ROOT_ID,
      authoritativeHierarchy: nodes,
      content,
      lastSuccessfulSyncAt: options.lastSuccessfulSyncAt ?? FIXED_TIME,
      lastHierarchyDiscovery: options.lastHierarchyDiscovery
        ?? { completedAt: FIXED_TIME, complete: true },
      lastFullReconciliationAt: options.lastFullReconciliationAt ?? null,
    },
  });
  return { storage, plan };
}


function collectReferences(blocks, output = new Set()) {
  for (const block of blocks) {
    if (block.type === "page_reference") output.add(block.targetPageId);
    collectReferences(block.children || [], output);
  }
  return [...output].sort();
}


async function manifest(root) {
  return JSON.parse(await fs.readFile(path.join(root, ".docnest", "manifest.json"), "utf8"));
}


function manifestPage(value, pageId) {
  return value.pages.find((entry) => entry.projectId === PROJECT_ID && entry.pageId === pageId);
}


function projectState(value) {
  return value.projects.find((project) => project.projectId === PROJECT_ID);
}


function request(root, mode, signal) {
  return {
    projectId: PROJECT_ID,
    rootPageId: ROOT_ID,
    storageRoot: root,
    mode,
    ...(signal ? { signal } : {}),
  };
}
// Getters retain live hook-owned resources; each test worker has its own fixture module.
Object.defineProperties(module.exports, {
  test: { enumerable: true, get: () => test },
  assert: { enumerable: true, get: () => assert },
  createHash: { enumerable: true, get: () => createHash },
  fs: { enumerable: true, get: () => fs },
  os: { enumerable: true, get: () => os },
  path: { enumerable: true, get: () => path },
  SyncEngine: { enumerable: true, get: () => SyncEngine },
  SYNC_MODES: { enumerable: true, get: () => SYNC_MODES },
  createNormalizedPage: { enumerable: true, get: () => createNormalizedPage },
  planHierarchyPaths: { enumerable: true, get: () => planHierarchyPaths },
  planPageAssets: { enumerable: true, get: () => planPageAssets },
  createAssetCandidate: { enumerable: true, get: () => createAssetCandidate },
  convertPageToCandidate: { enumerable: true, get: () => convertPageToCandidate },
  AssetRetriever: { enumerable: true, get: () => AssetRetriever },
  createCommitter: { enumerable: true, get: () => createCommitter },
  createStorage: { enumerable: true, get: () => createStorage },
  PROJECT_ID: { enumerable: true, get: () => PROJECT_ID },
  ROOT_ID: { enumerable: true, get: () => ROOT_ID },
  FIXED_TIME: { enumerable: true, get: () => FIXED_TIME },
  UPDATED_TIME: { enumerable: true, get: () => UPDATED_TIME },
  temporaryStorage: { enumerable: true, get: () => temporaryStorage },
  hierarchy: { enumerable: true, get: () => hierarchy },
  paragraph: { enumerable: true, get: () => paragraph },
  pageReference: { enumerable: true, get: () => pageReference },
  image: { enumerable: true, get: () => image },
  page: { enumerable: true, get: () => page },
  pageRecord: { enumerable: true, get: () => pageRecord },
  canceledError: { enumerable: true, get: () => canceledError },
  fakeReader: { enumerable: true, get: () => fakeReader },
  fakeDiscovery: { enumerable: true, get: () => fakeDiscovery },
  fakeAssets: { enumerable: true, get: () => fakeAssets },
  engineFor: { enumerable: true, get: () => engineFor },
  seedProject: { enumerable: true, get: () => seedProject },
  collectReferences: { enumerable: true, get: () => collectReferences },
  manifest: { enumerable: true, get: () => manifest },
  manifestPage: { enumerable: true, get: () => manifestPage },
  projectState: { enumerable: true, get: () => projectState },
  request: { enumerable: true, get: () => request },
});
