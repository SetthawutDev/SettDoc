/*
 * Purpose: Checks r05 sync status behavior with isolated fixtures and controlled external boundaries.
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
const { validateSyncCommand } = require("../../packages/shared-contracts/src/desktop-sync.cjs");
const { issuesFromResult, safeIssues } = require("../../packages/shared-contracts/src/sync-issues.cjs");
const { LatestRunRepository, validateLatestRuns } = require("../../packages/storage/src/latest-run-repository.cjs");
const pageId = "11111111-1111-4111-8111-111111111111";
const terminal = { mode: "full", outcome: "partial_success", startedAt: "2026-10-26T00:00:00.000Z", completedAt: "2026-10-26T00:01:00.000Z",
  summary: { committed: 1, relocated: 0, unchanged: 0, failed: 1, inaccessible: 0, conflicted: 0 },
  failures: [{ pageId, stage: "ownership", category: "ownership_changed", message: "PRIVATE TOKEN", stack: "PRIVATE STACK" }] };
function loadIpc(coordinator) {
  const source = path.resolve(__dirname, "../../apps/desktop/main/src/sync-ipc.cjs");
  const localRequire = createRequire(source), handlers = new Map(), module = { exports: {} };
  vm.runInNewContext(syncFs.readFileSync(source, "utf8"), { module, require: (name) => name === "electron"
    ? { ipcMain: { handle: (key, fn) => handlers.set(key, fn) } } : localRequire(name) });
  module.exports.registerSyncIpc({ syncCoordinator: coordinator });
  return handlers;
}
test("routine command is exact; legacy explicit modes remain compatible", () => {
  assert.deepEqual(validateSyncCommand({ type: "requestSync", projectKey: "root" }), { type: "requestSync", projectKey: "root" });
  for (const mode of ["incremental", "refresh_hierarchy", "full"]) {
    assert.equal(validateSyncCommand({ type: "runProject", projectKey: "root", mode }).mode, mode);
  }
  for (const command of [{ type: "requestSync", projectKey: "root", mode: "full" }, { type: "requestSync", projectKey: "root", localPath: "/private" }, { type: "requestSync", projectKey: "" }]) assert.throws(() => validateSyncCommand(command));
});
test("IPC routine action reaches requestSync, preserving explicit modes and canceled/failed distinction", async () => {
  const calls = [];
  const state = { activity: "idle", activeMode: null, latestResult: terminal };
  const handlers = loadIpc({ getProjectState: () => state,
    requestSync: async (key) => calls.push(["routine", key]), runProject: async (input) => calls.push(["explicit", input.mode]) });
  const perform = handlers.get("docnest:sync:perform");
  const result = await perform(null, { type: "requestSync", projectKey: "root" });
  await perform(null, { type: "runProject", projectKey: "root", mode: "full" });
  assert.deepEqual(calls, [["routine", "root"], ["explicit", "full"]]);
  assert.equal(result.latestRun.issues[0].kind, "ownership");
  assert.equal(result.latestRun.issues[0].pageId, pageId);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|stack|message/);
  for (const [outcome, mapped] of [["success", "success"], ["partial_success", "partialSuccess"], ["failed", "failed"], ["canceled", "canceled"]]) {
    state.latestResult = { ...terminal, outcome, summary: { ...terminal.summary, failed: outcome === "success" ? 0 : 1 } };
    assert.equal(handlers.get("docnest:sync:get")(null, "root").latestRun.outcome, mapped);
  }
  state.latestResult = { ...terminal, outcome: "success" };
  assert.equal(handlers.get("docnest:sync:get")(null, "root").latestRun.outcome, "partialSuccess");
});
test("issue evidence is bounded, sanitizes locations, and never infers ownership from counts", () => {
  assert.deepEqual(issuesFromResult({ outcome: "failed", summary: { failed: 9 } }), []);
  assert.equal(safeIssues(Array.from({ length: 99 }, () => ({ kind: "ownership", pageId, relativePath: "Project/Requirements/index.md", token: "PRIVATE" }))).length, 5);
  for (const relativePath of ["/private/a.md", "../a.md", "Project/../a.md", "Project\\a.md", "file:///a.md", "a\n.md", "a".repeat(513) + ".md"]) {
    assert.deepEqual(safeIssues([{ kind: "bogus PRIVATE", pageId: "PRIVATE", relativePath }]), [{ kind: "unknown" }]);
  }
  assert.deepEqual(safeIssues([{ kind: "ownership", relativePath: "Project/Requirements/index.md" }]), [{ kind: "ownership", relativePath: "Project/Requirements/index.md" }]);
});
test("safe issue evidence survives restart and old history remains readable without migration", async (t) => {
  const stateDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-r05-history-"));
  t.after(() => fs.rm(stateDirectory, { recursive: true, force: true }));
  const repository = new LatestRunRepository({ stateDirectory });
  await repository.set("root", { ...terminal, issues: [{ kind: "ownership", pageId, relativePath: "Project/Requirements/index.md", message: "PRIVATE" }] });
  const stored = (await new LatestRunRepository({ stateDirectory }).load()).runs[0];
  assert.deepEqual(stored.issues, [{ kind: "ownership", relativePath: "Project/Requirements/index.md", pageId }]);
  assert.doesNotMatch(await fs.readFile(repository.filePath, "utf8"), /PRIVATE|stack|message/);
  const old = { ...stored }; delete old.issues;
  validateLatestRuns({ schemaVersion: 1, runs: [old] });
  const handlers = loadIpc({ getProjectState: () => ({ activity: "idle", activeMode: null, latestResult: old }) });
  const snapshot = handlers.get("docnest:sync:get")(null, "root");
  assert.equal(snapshot.latestRun.outcome, "partialSuccess");
  assert.equal(snapshot.latestRun.issues[0].kind, "unknown");
  assert.throws(() => validateLatestRuns({ schemaVersion: 1, runs: [{ ...stored, issues: [{ kind: "ownership", relativePath: "/private/a.md" }] }] }));
});
