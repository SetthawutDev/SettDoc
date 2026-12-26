/*
 * Purpose: Checks rel02 failure classification behavior with isolated fixtures and controlled external boundaries.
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
const { createDesktopSyncCoordinator } = require("../../apps/desktop/main/src/sync-coordinator.cjs");
const { LatestRunRepository } = require("../../packages/storage/src/latest-run-repository.cjs");
const { SyncEngine } = require("../../packages/sync-core/src/sync-engine.cjs");
const { issueFromError, safeIssues, issuesFromResult } = require("../../packages/shared-contracts/src/sync-issues.cjs");

const summary = { committed: 2, relocated: 0, unchanged: 1, failed: 0, inaccessible: 0, conflicted: 0 };
const history = { mode: "full", outcome: "success", summary, issues: [],
  startedAt: "2026-10-01T00:00:00.000Z", completedAt: "2026-10-01T00:01:00.000Z" };
const error = (code) => Object.assign(new Error("PRIVATE MESSAGE"), { code, stack: "PRIVATE STACK" });

async function fixture(t) {
  const stateDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-rel02-"));
  t.after(() => fs.rm(stateDirectory, { recursive: true, force: true }));
  const project = { rootPageId: "root", relativeMirrorFolder: "mirror", paused: false };
  const repository = { getProject: async (key) => key === "root" ? project : null,
    load: async () => ({ projects: [project], mainFolder: "/unused", connection: { status: "connected" }, globallyPaused: false }) };
  const latest = new LatestRunRepository({ stateDirectory });
  const runtime = {
    runProject: async () => ({ mode: "full", outcome: "success", summary: { ...summary }, pages: [], failures: [], removalCandidates: [] }),
    getCleanupStatus: async () => ({ pendingCount: 0, missingPageCount: 0 }),
    finishCleanup: async () => ({ pendingCount: 0 }),
  };
  const create = (overrides = {}) => createDesktopSyncCoordinator({ stateDirectory, repository, runtime, latestRunRepository: latest, ...overrides });
  return { stateDirectory, runtime, latest, create };
}

function ipc(coordinator) {
  const source = path.resolve(__dirname, "../../apps/desktop/main/src/sync-ipc.cjs");
  const localRequire = createRequire(source), handlers = new Map(), module = { exports: {} };
  vm.runInNewContext(syncFs.readFileSync(source, "utf8"), { module, require: (name) => name === "electron"
    ? { ipcMain: { handle: (key, fn) => handlers.set(key, fn) } } : localRequire(name) });
  module.exports.registerSyncIpc({ syncCoordinator: coordinator });
  return () => JSON.parse(JSON.stringify(handlers.get("docnest:sync:get")(null, "root")));
}

for (const cleanup of ["pending", "throws"]) test(`A: successful pages with ${cleanup} cleanup retain zero failed pages`, async (t) => {
  const f = await fixture(t);
  f.runtime.finishCleanup = async () => {
    if (cleanup === "throws") throw error("STORAGE_UNAVAILABLE");
    return { pendingCount: 1 };
  };
  const c = f.create();
  const run = await c.runProject({ projectKey: "root", mode: "full" });
  assert.equal(run.outcome, "partial_success");
  assert.equal(run.summary.failed, 0);
  assert.ok(run.issues.some((issue) => issue.kind === "cleanup"));
  const snapshot = ipc(c)();
  assert.equal(snapshot.latestRun.counts.failed, 0);
  assert.equal(snapshot.maintenance.status, cleanup === "pending" ? "pending" : "unavailable");
  assert.equal(snapshot.maintenance.issues[0].scope, "maintenance");
  assert.doesNotMatch(JSON.stringify(snapshot), /PRIVATE/);
});

test("page failure plus pending maintenance preserves the page count and both kinds of evidence", async (t) => {
  const f = await fixture(t);
  f.runtime.runProject = async () => ({ mode: "full", outcome: "partial_success",
    summary: { ...summary, failed: 1 }, failures: [{ pageId: "11111111-1111-4111-8111-111111111111", stage: "ownership", category: "ownership_changed" }] });
  f.runtime.getCleanupStatus = async () => ({ pendingCount: 2 });
  const c = f.create();
  const run = await c.runProject({ projectKey: "root", mode: "full" });
  assert.equal(run.summary.failed, 1);
  assert.ok(run.issues.some((issue) => issue.kind === "ownership"));
  assert.ok(run.issues.some((issue) => issue.kind === "cleanup"));
  assert.equal(ipc(c)().latestRun.counts.failed, 1);
});

for (const outcome of ["success", "failed"]) test(`B: startup inspection error preserves ${outcome} history and its exact durable bytes`, async (t) => {
  const f = await fixture(t);
  await f.latest.set("root", { ...history, outcome, summary: { ...summary, failed: outcome === "failed" ? 1 : 0 },
    issues: outcome === "success" ? [] : [{ kind: "ownership", relativePath: "index.md" }] });
  const before = await fs.readFile(f.latest.filePath);
  const stored = (await f.latest.load()).runs[0];
  f.runtime.getCleanupStatus = async () => { throw error("STORAGE_UNAVAILABLE"); };
  const c = f.create(); await c.initialize();
  assert.deepEqual(c.getProjectState("root").latestResult, stored);
  assert.deepEqual(await fs.readFile(f.latest.filePath), before);
  const snapshot = ipc(c)();
  assert.equal(snapshot.maintenance.status, "unavailable");
  assert.equal(snapshot.maintenance.issues[0].code, "STORAGE_UNAVAILABLE");
  assert.equal(snapshot.latestRun.completedAt, history.completedAt);
});

for (const status of ["pending", "unavailable"]) test(`startup ${status} maintenance is separate from success history; absent history stays absent`, async (t) => {
  const f = await fixture(t);
  f.runtime.getCleanupStatus = async () => {
    if (status === "unavailable") throw error("STORAGE_UNAVAILABLE");
    return { pendingCount: 1, missingPageCount: 1 };
  };
  const empty = f.create(); await empty.initialize();
  assert.equal(empty.getProjectState("root").latestResult, null);
  assert.equal(ipc(empty)().maintenance.status, status);
  await assert.rejects(fs.stat(f.latest.filePath), { code: "ENOENT" });
  await f.latest.set("root", history);
  const before = await fs.readFile(f.latest.filePath);
  const c = f.create(); await c.initialize();
  assert.equal(c.getProjectState("root").latestResult.outcome, "success");
  assert.deepEqual(await fs.readFile(f.latest.filePath), before);
});

for (const code of ["CREDENTIAL_NOT_FOUND", "STORAGE_UNAVAILABLE"]) test(`C: project preflight ${code} is a safe run issue without a failed page`, async (t) => {
  const f = await fixture(t);
  f.runtime.runProject = async () => { throw error(code); };
  const c = f.create();
  await assert.rejects(c.runProject({ projectKey: "root", mode: "full" }), { code });
  const snapshot = ipc(c)();
  assert.equal(snapshot.latestRun.outcome, "failed");
  assert.equal(snapshot.latestRun.counts.failed, 0);
  assert.deepEqual(snapshot.latestRun.issues, [{ kind: "unknown", scope: "run", code }]);
  const restarted = f.create(); await restarted.initialize();
  assert.deepEqual(ipc(restarted)().latestRun.issues, snapshot.latestRun.issues);
  assert.doesNotMatch(await fs.readFile(f.latest.filePath, "utf8"), /PRIVATE|stack|message/);
});

for (const failure of ["exclusive", "snapshot"]) test(`engine ${failure} failure before page work has zero failed pages`, async () => {
  let pagesRead = 0;
  const engine = new SyncEngine({ reader: { retrievePage: async () => { pagesRead += 1; }, readPage: async () => {} },
    assetRetriever: { retrieve: async () => {} }, storage: {
      runExclusive: async (_root, action) => { if (failure === "exclusive") throw error("STORAGE_UNAVAILABLE"); return action(); },
      load: async () => ({ status: "conflict", reason: "RECOVERY_REQUIRED" }),
    } });
  const result = await engine.run({ projectId: "root", rootPageId: "root", storageRoot: "/unused", mode: "incremental" });
  assert.equal(result.outcome, "failed");
  assert.equal(result.summary.failed, 0);
  assert.equal(result.pages.length, 0);
  assert.equal(result.failures.length, 1);
  assert.equal(issuesFromResult(result)[0].scope, "run");
  assert.equal(issuesFromResult(result)[0].code, failure === "exclusive" ? "STORAGE_UNAVAILABLE" : "RECOVERY_REQUIRED");
  assert.equal(pagesRead, 0);
});

test("maintenance recovery clears current attention only after the existing completion path succeeds", async (t) => {
  const f = await fixture(t);
  f.runtime.getCleanupStatus = async () => { throw error("STORAGE_UNAVAILABLE"); };
  const c = f.create(); await c.initialize();
  assert.equal(ipc(c)().maintenance.status, "unavailable");
  const run = await c.runProject({ projectKey: "root", mode: "full" });
  assert.equal(run.outcome, "success");
  assert.equal(ipc(c)().maintenance, null);
});

test("latest-result persistence failure leaves history intact and pending maintenance reconstructible", async (t) => {
  const f = await fixture(t);
  await f.latest.set("root", history);
  const before = await fs.readFile(f.latest.filePath);
  const broken = new LatestRunRepository({ stateDirectory: f.stateDirectory,
    fileSystem: { ...fs, rename: async () => { throw error("EIO"); } } });
  f.runtime.finishCleanup = f.runtime.getCleanupStatus = async () => ({ pendingCount: 1 });
  const c = f.create({ latestRunRepository: broken });
  await assert.rejects(c.runProject({ projectKey: "root", mode: "full" }), { code: "EIO" });
  assert.deepEqual(await fs.readFile(f.latest.filePath), before);
  assert.equal(c.getProjectState("root").latestResult.outcome, "partial_success");
  const restarted = f.create(); await restarted.initialize();
  assert.deepEqual(await fs.readFile(f.latest.filePath), before);
  assert.equal(ipc(restarted)().maintenance.status, "pending");
  assert.equal(ipc(restarted)().latestRun.outcome, "success");
});

test("classification evidence is allowlisted and legacy records remain unchanged when another run is written", async (t) => {
  const f = await fixture(t);
  const legacy = { projectKey: "legacy", ...history }; delete legacy.issues;
  await fs.writeFile(f.latest.filePath, JSON.stringify({ schemaVersion: 1, runs: [legacy] }) + "\n");
  const issue = issueFromError(error("PRIVATE CODE"));
  assert.deepEqual(issue, { kind: "unknown", scope: "run", code: "operation_failed" });
  assert.deepEqual(safeIssues([{ ...issue, message: "PRIVATE MESSAGE", stack: "PRIVATE STACK", relativePath: "/private/secret.md" }]), [issue]);
  assert.deepEqual(safeIssues([{ kind: "unknown", scope: "PRIVATE", code: "PRIVATE" }]), [{ kind: "unknown" }]);
  await f.latest.set("root", { ...history, outcome: "failed", issues: [issue] });
  assert.deepEqual((await f.latest.load()).runs.find((run) => run.projectKey === "legacy"), legacy);
  assert.doesNotMatch(await fs.readFile(f.latest.filePath, "utf8"), /PRIVATE/);
  const hierarchy = issuesFromResult({ outcome: "partial_success",
    failures: [{ stage: "hierarchy_page_metadata", category: "inaccessible", pageId: "11111111-1111-4111-8111-111111111111" }] });
  assert.equal(hierarchy[0].scope, "run");
  assert.equal(hierarchy[0].code, "inaccessible");
});

for (const followup of ["blocked", "preflight", "page"]) test(`deferred publication ${followup} keeps page and maintenance failures distinct`, async (t) => {
  const f = await fixture(t);
  let calls = 0;
  f.runtime.runProject = async () => {
    if (++calls === 1) return { mode: "full", outcome: "success", summary: { ...summary },
      pages: [{ pageId: "root", status: "committed" }], failures: [], deferredPageIds: ["new"] };
    if (followup === "preflight") throw error("CREDENTIAL_NOT_FOUND");
    return { mode: "incremental", outcome: "failed", summary: { failed: 1 },
      pages: [{ pageId: "new", status: "failed" }], failures: [{ pageId: "new", stage: "page_processing", category: "temporary_failure" }] };
  };
  if (followup === "blocked") f.runtime.finishCleanup = async () => ({ pendingCount: 1 });
  const c = f.create();
  const run = await c.runProject({ projectKey: "root", mode: "full" });
  assert.equal(run.outcome, "partial_success");
  assert.equal(run.summary.failed, followup === "page" ? 1 : 0);
  assert.equal(calls, followup === "blocked" ? 1 : 2);
  if (followup === "preflight") assert.ok(run.issues.some((issue) => issue.scope === "run" && issue.code === "CREDENTIAL_NOT_FOUND"));
  if (followup !== "page") {
    assert.equal(c.getProjectState("root").maintenance.status, "pending");
    assert.equal(run.pages.find((page) => page.pageId === "new").status, "pending");
  } else assert.equal(c.getProjectState("root").maintenance, null);
});

test("V1.0.1 coordinator retains sanitized API diagnostics after successful Refresh without stale Attention", async (t) => {
  const { SyncDiagnosticRepository } = require("../../packages/storage/src/sync-diagnostic-repository.cjs");
  const f = await fixture(t);
  f.runtime.runProject = async () => ({ mode: "incremental", outcome: "failed",
    summary: { ...summary, inaccessible: 1 }, failures: [{ pageId: "page", stage: "page_metadata",
      category: "inaccessible", httpStatus: 404, notionCode: "object_not_found", token: "ntn_PRIVATE",
      message: "PRIVATE PAGE CONTENT", headers: { authorization: "PRIVATE" } }], removalCandidates: [] });
  const c = f.create();
  await c.runProject({ projectKey: "root", mode: "incremental" });
  f.runtime.runProject = async () => ({ mode: "refresh_hierarchy", outcome: "success",
    summary: { ...summary }, failures: [], removalCandidates: [] });
  await c.runProject({ projectKey: "root", mode: "refresh_hierarchy" });
  const stored = await new SyncDiagnosticRepository({ stateDirectory: f.stateDirectory }).load();
  assert.equal(stored.entries.length, 1);
  assert.equal(stored.entries[0].httpStatus, 404);
  assert.equal(stored.entries[0].notionCode, "object_not_found");
  assert.doesNotMatch(JSON.stringify(stored), /PRIVATE|authorization|token/);
  assert.equal(c.getProjectState("root").latestResult.outcome, "success");
  const snapshot = ipc(c)();
  assert.equal(snapshot.latestRun.outcome, "success");
  assert.deepEqual(snapshot.latestRun.issues, []);
});
