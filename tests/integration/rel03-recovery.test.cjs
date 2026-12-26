/*
 * Purpose: Checks rel03 recovery behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const syncFs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const { NotionReader, NotionReaderError } = require("../../packages/sync-core/src/notion-reader.cjs");
const { AssetRetriever } = require("../../packages/sync-core/src/asset-retriever.cjs");
const { SyncEngine } = require("../../packages/sync-core/src/sync-engine.cjs");
const { issuesFromResult, issueFromError } = require("../../packages/shared-contracts/src/sync-issues.cjs");
const { LatestRunRepository } = require("../../packages/storage/src/latest-run-repository.cjs");
const { createDesktopSyncCoordinator } = require("../../apps/desktop/main/src/sync-coordinator.cjs");
const { createNotionApi } = require("../../apps/desktop/main/src/sync-runtime.cjs");
const { createNotionRequestQueue } = require("../../apps/desktop/main/src/notion-request-queue.cjs");
const { SafeFilesystemError } = require("../../packages/platform-macos/src/safe-filesystem.cjs");
const id = "11111111-1111-4111-8111-111111111111";
const upstream = (fields) => Object.assign(new Error("PRIVATE TOKEN HEADER STACK"), fields);
function readerFailure(error, maxRetries = 0) {
  let attempts = 0, waits = 0;
  const reader = new NotionReader({ api: { retrievePage: async () => { attempts++; throw error; }, listBlockChildren: async () => {} },
    maxRetries, sleep: async () => { waits++; } });
  return { reader, attempts: () => attempts, waits: () => waits };
}
function ipc(coordinator) {
  const source = path.resolve(__dirname, "../../apps/desktop/main/src/sync-ipc.cjs");
  const localRequire = createRequire(source), handlers = new Map(), module = { exports: {} };
  vm.runInNewContext(syncFs.readFileSync(source, "utf8"), { module, require: name => name === "electron"
    ? { ipcMain: { handle: (key, fn) => handlers.set(key, fn) } } : localRequire(name) });
  module.exports.registerSyncIpc({ syncCoordinator: coordinator });
  return { get: () => JSON.parse(JSON.stringify(handlers.get("docnest:sync:get")(null, id))),
    perform: input => handlers.get("docnest:sync:perform")(null, input) };
}
async function fixture(t) {
  const stateDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-rel03-"));
  t.after(() => fs.rm(stateDirectory, { recursive: true, force: true }));
  const project = { rootPageId: id, relativeMirrorFolder: "mirror", paused: false };
  const repository = { getProject: async key => key === id ? project : null,
    load: async () => ({ projects: [project], connection: { status: "connected" }, mainFolder: "/unused", globallyPaused: true }) };
  return { stateDirectory, repository, latest: new LatestRunRepository({ stateDirectory }) };
}

for (const [status, code] of [[401, "authentication_required"], [403, "inaccessible"], [404, "inaccessible"],
  [Object.assign(new TypeError("PRIVATE"), { cause: { code: "ECONNRESET" } }), "network_failure"],
  [new NotionReaderError("malformed_response", "Safe malformed response"), "malformed_response"]]) {
  test(`HTTP ${status} keeps the correct cause through engine, history, and IPC`, async t => {
    const f = await fixture(t), h = readerFailure(typeof status === "number" ? upstream({ status }) : status);
    const engine = new SyncEngine({ reader: h.reader, assetRetriever: { retrieve: async () => {} }, storage: {
      runExclusive: async (_root, action) => action(),
      load: async () => ({ status: "ready", pages: [{ valid: true, entry: { pageId: id, targetRelativePath: "index.md", assets: [] } }],
        project: { projectId: id, rootPageId: id, content: [], authoritativeHierarchy: [{ pageId: id, parentPageId: null, title: "Synthetic" }] } }),
      saveProjectState: async () => ({ status: "committed" }),
    } });
    const runtime = { runProject: async () => engine.run({ projectId: id, rootPageId: id, storageRoot: "/unused", mode: "incremental" }) };
    const c = createDesktopSyncCoordinator({ ...f, runtime });
    const result = await c.runProject({ projectKey: id, mode: "incremental" });
    assert.equal(result.failures[0].category, code);
    const snapshot = ipc(c).get();
    if (code === "inaccessible") assert.equal(snapshot.latestRun.issues[0].kind, "inaccessible");
    else assert.equal(snapshot.latestRun.issues[0].code, code);
    const restarted = createDesktopSyncCoordinator({ ...f, runtime }); await restarted.initialize();
    assert.deepEqual(ipc(restarted).get().latestRun.issues, snapshot.latestRun.issues);
    assert.doesNotMatch(JSON.stringify(snapshot), /PRIVATE|HEADER|TOKEN|stack/);
  });
}

for (const [name, error, code, expectedAttempts] of [
  ["network TypeError with a known cause", Object.assign(new TypeError("PRIVATE fetch failed"), { cause: { code: "ECONNRESET" } }), "network_failure", 1],
  ["coded network error", upstream({ code: "ECONNRESET" }), "network_failure", 3],
  ["unexplained TypeError", new TypeError("PRIVATE"), "upstream_failure", 1],
  ["explicit malformed data", new NotionReaderError("malformed_response", "Safe malformed data"), "malformed_response", 1],
  ["invalid JSON", new SyntaxError("PRIVATE JSON"), "malformed_response", 1],
]) test(`${name} has grounded classification and preserves the existing retry decision`, async () => {
  const h = readerFailure(error, 2);
  await assert.rejects(h.reader.retrievePage(id), e => e.code === code && !e.message.includes("PRIVATE"));
  assert.equal(h.attempts(), expectedAttempts);
});

for (const status of [429, 529]) test(`exhausted ${status} retains safe page-level cause without multiplying transport retries`, async () => {
  let now = 0, attempts = 0;
  const queue = createNotionRequestQueue({ maxRetries: 2, now: () => now, random: () => 0, wait: async ms => { now += ms; } });
  const reader = new NotionReader({ api: createNotionApi(async () => {
    attempts++;
    return { ok: false, status, headers: { get: () => "1" }, json: async () => ({ code: status === 429 ? "rate_limited" : "service_overload", message: "PRIVATE" }) };
  }, "synthetic-token", queue), sleep: async () => assert.fail("reader must not multiply transport retries") });
  let error; try { await reader.retrievePage(id); } catch (e) { error = e; }
  assert.equal(error.code, "rate_limited"); assert.equal(attempts, 3);
  assert.equal(issuesFromResult({ outcome: "failed", failures: [{ pageId: id, stage: "page_metadata", category: error.code }] })[0].code, "rate_limited");
});

for (const [name, error, code] of [
  ["missing credentials", upstream({ code: "CREDENTIAL_NOT_FOUND" }), "CREDENTIAL_NOT_FOUND"],
  ["unavailable storage", upstream({ code: "STORAGE_UNAVAILABLE" }), "STORAGE_UNAVAILABLE"],
  ["permission", upstream({ code: "EACCES" }), "STORAGE_PERMISSION_DENIED"],
  ["read-only storage", upstream({ code: "EROFS" }), "STORAGE_WRITE_FAILED"],
  ["full storage", upstream({ code: "ENOSPC" }), "STORAGE_FULL"],
  ["native permission", new SafeFilesystemError("OPERATION_FAILED", "PRIVATE", { operation: "publish_exclusive", systemError: os.constants.errno.EACCES }), "STORAGE_PERMISSION_DENIED"],
]) test(`${name} is a safe run-level issue with zero failed pages`, async t => {
  const f = await fixture(t);
  const c = createDesktopSyncCoordinator({ ...f, runtime: { runProject: async () => { throw error; } } });
  await assert.rejects(c.runProject({ projectKey: id, mode: "full" }));
  const run = ipc(c).get().latestRun;
  assert.equal(run.counts.failed, 0); assert.equal(run.issues[0].scope, "run"); assert.equal(run.issues[0].code, code);
  assert.doesNotMatch(await fs.readFile(f.latest.filePath, "utf8"), /PRIVATE|HEADER|TOKEN|stack/);
});

for (const [where, status, code] of [["source", 401, "authentication_required"], ["source", 403, "inaccessible"], ["source", 404, "inaccessible"], ["download", 401, "asset_unavailable"],
  ["download", 404, "asset_unavailable"], ["download", 429, "rate_limited"]]) test(`required asset ${where} ${status} retains a meaningful cause`, async () => {
  const retriever = new AssetRetriever({ maxRetries: 0,
    notionApi: { retrieveBlock: async () => { if (where === "source") throw upstream({ status });
      return { id: "block", type: "image", image: { type: "external", external: { url: "https://example.invalid/synthetic" } } }; } },
    download: { download: async () => { throw upstream({ status }); } } });
  await assert.rejects(retriever.retrieve({ referenceId: "asset", sourceBlockId: "block", type: "image", targetRelativePath: "assets/image.png" }), e => e.code === code);
});

for (const code of ["NO_RETRY_AVAILABLE", "STORAGE_BUSY", "PROJECT_NOT_FOUND", "PROJECT_REMOVING", "APP_STOPPING"]) {
  test(`pre-run ${code} is a safe rejection and leaves historical results unchanged`, async () => {
    const history = { mode: "full", outcome: "success", summary: {}, completedAt: "2026-10-01T00:01:00Z" };
    const state = { activity: "idle", latestResult: history };
    const api = ipc({ getProjectState: () => state, retryProject: async () => { throw upstream({ code }); } });
    const result = await api.perform({ type: "retryProject", projectKey: id });
    assert.equal(result.rejection.code, code);
    assert.equal(state.latestResult, history);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE|HEADER|TOKEN|stack/);
  });
}
test("invalid sync requests return a safe rejection without starting a writer", async () => {
  const api = ipc({ getProjectState: () => assert.fail("invalid commands must not inspect arbitrary project state"),
    runProject: async () => assert.fail("invalid command must not start a writer") });
  const result = await api.perform({ type: "runProject", projectKey: "PRIVATE", mode: "PRIVATE" });
  assert.equal(result.rejection.code, "INVALID_SYNC_REQUEST");
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
});

test("a failed run returned by the coordinator stays a completed result rather than an operational rejection", async t => {
  const f = await fixture(t);
  const c = createDesktopSyncCoordinator({ ...f, runtime: { runProject: async () => { throw upstream({ code: "CREDENTIAL_NOT_FOUND" }); } } });
  const result = await ipc(c).perform({ type: "runProject", projectKey: id, mode: "full" });
  assert.equal(result.rejection, undefined);
  assert.equal(result.latestRun.outcome, "failed");
  assert.equal(result.latestRun.counts.failed, 0);
  assert.equal(result.latestRun.issues[0].code, "CREDENTIAL_NOT_FOUND");
});

test("real coordinator storage barrier rejects without history writes or a second writer", async t => {
  const f = await fixture(t);
  await f.latest.set(id, { mode: "full", outcome: "success", summary: {},
    startedAt: "2026-10-01T00:00:00.000Z", completedAt: "2026-10-01T00:01:00.000Z" });
  let release, entered;
  const gate = new Promise(resolve => { release = resolve; });
  const ready = new Promise(resolve => { entered = resolve; });
  const c = createDesktopSyncCoordinator({ ...f, runtime: {
    beginStorageChange: () => ({ wait: async () => {}, release() {} }),
    runProject: async () => assert.fail("barrier must prevent a writer"),
  } });
  await c.initialize();
  const before = await fs.readFile(f.latest.filePath, "utf8");
  const operation = c.withStorageChange(async () => { entered(); await gate; });
  await ready;
  try {
    const result = await ipc(c).perform({ type: "retryProject", projectKey: id });
    assert.equal(result.rejection.code, "STORAGE_BUSY");
    assert.equal(c.getProjectState(id).activity, "idle");
    assert.equal(await fs.readFile(f.latest.filePath, "utf8"), before);
  } finally { release(); await operation; }
});

test("unrecognized and wrapped filesystem evidence stays bounded and never leaks details", () => {
  const native = new SafeFilesystemError("OPERATION_FAILED", "PRIVATE", { operation: "publish_exclusive", systemError: os.constants.errno.EIO,
    mutationState: "unknown", durability: "unknown" });
  assert.equal(issueFromError(Object.assign(new Error("PRIVATE wrapper"), { cause: native })).code, "STORAGE_WRITE_FAILED");
  assert.equal(native.mutationState, "unknown"); assert.equal(native.durability, "unknown");
  assert.equal(issueFromError(upstream({ systemError: os.constants.errno.EACCES })).code, "operation_failed");
});

test("real runtime permission checks retain their cause through startup recovery and subsequent run rejection", async t => {
  const f = await fixture(t), source = path.resolve(__dirname, "../../apps/desktop/main/src/sync-runtime.cjs");
  const localRequire = createRequire(source), module = { exports: {} };
  vm.runInNewContext(syncFs.readFileSync(source, "utf8"), { module, __dirname: path.dirname(source),
    require: name => name === "node:fs/promises" ? { ...fs, realpath: async value => value, stat: async () => ({ isDirectory: () => true }),
      access: async () => { throw upstream({ code: "EACCES" }); } } : localRequire(name) });
  const runtime = module.exports.createSyncRuntime({ ...f, credentialStore: { readToken: async () => assert.fail("permission failure must not read credentials") },
    fetchImpl: async () => assert.fail("permission failure must not contact Notion") });
  const c = createDesktopSyncCoordinator({ ...f, runtime }); await c.initialize();
  assert.equal(c.getProjectState(id).latestResult, null);
  assert.equal(c.getProjectState(id).maintenance.issues[0].code, "STORAGE_PERMISSION_DENIED");
  const result = await ipc(c).perform({ type: "runProject", projectKey: id, mode: "full" });
  assert.equal(result.latestRun.issues[0].code, "STORAGE_PERMISSION_DENIED");
  assert.equal(result.latestRun.counts.failed, 0);
});
