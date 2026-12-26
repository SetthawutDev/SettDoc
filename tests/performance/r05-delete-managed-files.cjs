/*
 * Purpose: Supports r05 delete managed files verification using synthetic inputs and explicit test boundaries.
 * Used by:
 *   - tests/integration/desktop-removal-performance.test.cjs
 */
"use strict";
const { nativeHelperSources } = require("../../packages/platform-macos/src/native-helper-sources.cjs");

// Disposable, offline native-filesystem profile of the real removal IPC path.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const syncFs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { performance } = require("node:perf_hooks");
const { execFileSync } = require("node:child_process");
const { createRequire } = require("node:module");
const vm = require("node:vm");
const repo = path.resolve(__dirname, "../..");
const load = name => require(path.join(repo, name));
const { SettingsRepository } = load("packages/storage/src/settings-repository.cjs");
const { SyncProjectStorage } = load("packages/storage/src/sync-project-storage.cjs");
const { SafePageCommitter } = load("packages/storage/src/safe-page-commit.cjs");
const { SafeManagedMutationCommitter } = load("packages/storage/src/safe-managed-mutation.cjs");
const { SafeTransactionMetadataStore } = load("packages/storage/src/safe-transaction-metadata.cjs");
const { MacOSSafeFilesystem } = load("packages/platform-macos/src/safe-filesystem.cjs");
const { createSafeFilesystemCommandExecutor } = load("packages/platform-macos/src/safe-filesystem-command-executor.cjs");
const { createNormalizedPage } = load("packages/sync-core/src/normalized-page.cjs");
const { convertPageToCandidate } = load("packages/sync-core/src/markdown-converter.cjs");
const { planPageAssets } = load("packages/sync-core/src/asset-planner.cjs");
const { createAssetCandidate } = load("packages/sync-core/src/asset-candidate.cjs");
const { createSyncRuntime } = load("apps/desktop/main/src/sync-runtime.cjs");
const { createDesktopSyncCoordinator } = load("apps/desktop/main/src/sync-coordinator.cjs");

function profiler() {
  let active = false;
  const metrics = {}, restores = [];
  const add = (key, ms = 0, bytes = 0) => {
    const value = metrics[key] ??= { calls: 0, ms: 0, bytes: 0 };
    value.calls++; value.ms += ms; value.bytes += bytes;
  };
  const timed = async (key, operation) => {
    if (!active) return operation();
    const start = performance.now();
    try { return await operation(); } finally { add(key, performance.now() - start); }
  };
  function wrap(object, method, key) {
    const original = object[method];
    object[method] = async function (...args) { return timed(key, () => original.apply(this, args)); };
    restores.push(() => { object[method] = original; });
  }
  for (const method of ["recoverLocked", "cleanupProject"]) wrap(SafePageCommitter.prototype, method, `page.${method}`);
  for (const method of ["recover", "reconstruct", "manifestTransaction", "commit"]) wrap(SafeManagedMutationCommitter.prototype, method, `managed.${method}`);
  for (const method of ["recover", "reconstruct", "observeManifest", "readTransactionRecords", "writeExclusiveSynced", "syncDirectory", "syncMutationDirectories"]) wrap(SafeTransactionMetadataStore.prototype, method, `metadata.${method}`);
  const observe = SafeTransactionMetadataStore.prototype.observeFile;
  SafeTransactionMetadataStore.prototype.observeFile = async function (...args) {
    const category = args[1] === ".docnest/manifest.json" ? "manifest" : args[1].includes("transactions/") || args[1].includes("managed-mutations/") ? "journal" : "other";
    const result = await timed(`observe.${category}`, () => observe.apply(this, args));
    if (active && result) add(`readBytes.${category}`, 0, result.bytes.length);
    return result;
  };
  restores.push(() => { SafeTransactionMetadataStore.prototype.observeFile = observe; });
  for (const method of ["readFile", "readdir", "lstat", "stat", "mkdir", "rename", "rm"]) wrap(fs, method, `fs.${method}`);
  const open = fs.open;
  fs.open = async (...args) => {
    const handle = await timed("fs.open", () => open(...args));
    if (!active) return handle;
    const directory = typeof args[1] === "number" && Boolean(args[1] & syncFs.constants.O_DIRECTORY);
    return new Proxy(handle, { get(target, key) {
      const value = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      if (!["readFile", "writeFile", "sync", "stat", "close"].includes(key)) return value.bind(target);
      return (...parameters) => timed(`handle.${key}${key === "sync" ? directory ? ".directory" : ".file" : ""}`, () => value.apply(target, parameters));
    } });
  };
  restores.push(() => { fs.open = open; });
  // Instrument the shared prototype so cached/destructured createHash imports
  // in production modules are measured as well.
  const hashPrototype = Object.getPrototypeOf(crypto.createHash("sha256"));
  const update = hashPrototype.update, digest = hashPrototype.digest, hashes = new WeakMap();
  hashPrototype.update = function (value, ...args) {
    if (!active) return update.call(this, value, ...args);
    const state = hashes.get(this) ?? { bytes: 0, ms: 0 }; hashes.set(this, state);
    state.bytes += Buffer.byteLength(value);
    const start = performance.now();
    try { return update.call(this, value, ...args); } finally { state.ms += performance.now() - start; }
  };
  hashPrototype.digest = function (...args) {
    if (!active) return digest.apply(this, args);
    const state = hashes.get(this) ?? { bytes: 0, ms: 0 }, start = performance.now();
    try { return digest.apply(this, args); }
    finally { add("hash.sha256", state.ms + performance.now() - start, state.bytes); }
  };
  restores.push(() => { hashPrototype.update = update; hashPrototype.digest = digest; });
  let closed = false;
  return { metrics, timed, begin() { active = true; }, end() { active = false; if (closed) return; closed = true; restores.reverse().forEach(restore => restore()); } };
}

async function mergeDirectory(source, destination) {
  await fs.mkdir(destination, { recursive: true });
  for (const entry of await fs.readdir(source, { withFileTypes: true })) {
    if (entry.name === "manifest.json") continue;
    const from = path.join(source, entry.name), to = path.join(destination, entry.name);
    if (entry.isDirectory()) await mergeDirectory(from, to);
    else { assert.equal(syncFs.existsSync(to), false, "fixture transaction IDs must be unique"); await fs.rename(from, to); }
  }
}

// Each scenario owns its temporary state so failures and parallel workers cannot contaminate
// another scenario.
async function createRemovalFixture({ pages = 60, progress = () => {} } = {}) {
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "docnest-removal-profile-")));
  const helper = path.join(directory, "safe-filesystem"), storageRoot = path.join(directory, "Mirror"), stateDirectory = path.join(directory, "state");
  await fs.mkdir(storageRoot);
  execFileSync("/usr/bin/xcrun", ["clang", "-std=c11", "-Wall", "-Wextra", "-Werror", "-Wpedantic", ...nativeHelperSources(path.join(repo, "packages/platform-macos/native/docnest-safe-filesystem.c")), "-o", helper]);
  const measurement = profiler();
  const safeFilesystemFactory = rootPath => {
    const executor = createSafeFilesystemCommandExecutor(helper);
    return new MacOSSafeFilesystem({ rootPath, helperExecutable: helper,
      executor: { execute: request => measurement.timed(`native.${request.args[0]}`, () => executor.execute(request)) } });
  };
  // Prepare real native-committed bundles independently, then merge their completed
  // journals and unchanged files. This excludes sync's own repeated recovery cost
  // from fixture preparation, while retaining realistic completed-sync history.
  const entries = [];
  for (let index = 0; index < pages; index++) {
    const seedRoot = path.join(directory, `seed-${index}`); await fs.mkdir(seedRoot);
    const pageId = `page-${String(index).padStart(3, "0")}`;
    const page = createNormalizedPage({ pageId, title: pageId, blocks: [{ id: `image-${index}`, type: "image", assetReference: { referenceId: `image-${index}`, name: "qa.png" }, caption: [], children: [] }] });
    const assetPlan = planPageAssets({ page, pageRelativeMarkdownPath: `${pageId}/index.md` });
    const candidate = convertPageToCandidate({ projectId: "root", targetRelativePath: `${pageId}/index.md`, page, referenceContext: { assetTargets: assetPlan.assetTargets } });
    const assetCandidates = assetPlan.assets.map(asset => createAssetCandidate({ referenceId: asset.referenceId, sourceBlockId: asset.sourceBlockId, targetRelativePath: asset.targetRelativePath, bytes: Buffer.alloc(65536, index % 256) }));
    const storage = new SyncProjectStorage({ safeFilesystemFactory });
    assert.equal((await storage.commitBundle({ storageRoot: seedRoot, candidate, assetPlan, assetCandidates })).status, "committed");
    const manifest = JSON.parse(await fs.readFile(path.join(seedRoot, ".docnest/manifest.json"), "utf8"));
    entries.push(...manifest.pages);
    await fs.rename(path.join(seedRoot, pageId), path.join(storageRoot, pageId));
    await mergeDirectory(path.join(seedRoot, ".docnest"), path.join(storageRoot, ".docnest"));
    if ((index + 1) % 10 === 0) progress(`Seeded ${index + 1}/${pages} native bundles`);
  }
  await fs.writeFile(path.join(storageRoot, ".docnest/manifest.json"), JSON.stringify({ version: 1, pages: entries, projects: [] }));
  await fs.writeFile(path.join(storageRoot, "unmanaged.txt"), "preserve synthetic unmanaged file");
  const repository = new SettingsRepository({ stateDirectory });
  await repository.setMainFolder(directory);
  await repository.addProject({ rootPageId: "root", rootPageUrl: "https://notion.so/root", displayTitle: "Disposable removal QA", relativeMirrorFolder: "Mirror", paused: false });
  const runtime = createSyncRuntime({ stateDirectory, repository, safeFilesystemFactory,
    credentialStore: { readToken: () => assert.fail("removal must not read credentials") }, fetchImpl: () => assert.fail("removal must not contact Notion") });
  const cleanup = runtime.cleanupProject;
  runtime.cleanupProject = key => measurement.timed("runtime.cleanupProject", () => cleanup(key));
  const coordinator = createDesktopSyncCoordinator({ stateDirectory, repository, runtime });
  const removal = coordinator.withProjectRemoval;
  coordinator.withProjectRemoval = (...args) => measurement.timed("coordinator.withProjectRemoval", () => removal(...args));
  const source = path.join(repo, "apps/desktop/main/src/project-details-ipc.cjs"), localRequire = createRequire(source), handlers = new Map(), module = { exports: {} };
  vm.runInNewContext(await fs.readFile(source, "utf8"), { module, require: name => name === "electron" ? {
    app: { getPath: () => stateDirectory }, ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) }, clipboard: {}, shell: {},
  } : localRequire(name) });
  module.exports.registerProjectDetailsIpc({ syncCoordinator: coordinator, runtime });
  return { directory, storageRoot, entries, repository, coordinator, measurement,
    async remove() {
      measurement.begin(); const start = performance.now();
      const pulse = setInterval(() => progress(`Removing: ${((performance.now() - start) / 1000).toFixed(1)}s; managed commits=${measurement.metrics['managed.commit']?.calls ?? 0}; journal observations=${measurement.metrics['observe.journal']?.calls ?? 0}`), 30000);
      let result;
      try { result = await handlers.get("docnest:project-details:perform")(null, "root", { type: "removeProjectDeleteManaged" }); }
      finally { clearInterval(pulse); measurement.end(); }
      return { pages, elapsedMs: performance.now() - start, result, metrics: measurement.metrics };
    },
    async dispose() { measurement.end(); coordinator.stop(); await fs.rm(directory, { recursive: true, force: true }); },
  };
}
module.exports = { createRemovalFixture };
if (require.main === module) (async () => {
  const pages = Number(process.argv[2] ?? 60), output = process.argv[3];
  if (!Number.isSafeInteger(pages) || pages < 1 || pages > 100) throw new Error("Choose 1–100 disposable pages.");
  const fixture = await createRemovalFixture({ pages, progress: message => console.log(message) });
  try {
    const report = await fixture.remove();
    assert.equal(report.result.status, "removed");
    assert.equal(await fixture.repository.getProject("root"), null);
    assert.equal(await fs.readFile(path.join(fixture.storageRoot, "unmanaged.txt"), "utf8"), "preserve synthetic unmanaged file");
    for (const entry of fixture.entries) assert.equal(syncFs.existsSync(path.join(fixture.storageRoot, entry.targetRelativePath)), false);
    if (output) await fs.writeFile(output, JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
  } finally { await fixture.dispose(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
