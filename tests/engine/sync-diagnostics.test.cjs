/*
 * Purpose: Checks sync diagnostics behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { LatestRunRepository } = require("../../packages/storage/src/latest-run-repository.cjs");
const { SyncDiagnosticRepository, DIAGNOSTIC_LIMIT } = require("../../packages/storage/src/sync-diagnostic-repository.cjs");
const { NotionReader } = require("../../packages/sync-core/src/notion-reader.cjs");
const { NotionHierarchyDiscovery } = require("../../packages/sync-core/src/notion-hierarchy-discovery.cjs");
const result = (failures = [], mode = "incremental") => ({ mode,
  outcome: failures.length ? "failed" : "success", summary: { failed: failures.length },
  startedAt: "2026-11-01T00:00:00.000Z", completedAt: "2026-11-01T00:00:01.000Z", failures });
async function fixture(t) {
  const stateDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-diagnostics-"));
  t.after(() => fs.rm(stateDirectory, { recursive: true, force: true }));
  return { latest: new LatestRunRepository({ stateDirectory }),
    history: new SyncDiagnosticRepository({ stateDirectory }), stateDirectory };
}
test("later successful Refresh replaces latest status while retaining only sanitized failure evidence across restart", async (t) => {
  const f = await fixture(t);
  await f.latest.set("project", result([{ pageId: "page", stage: "page_metadata", category: "inaccessible",
    httpStatus: 403, notionCode: "restricted_resource", message: "PRIVATE BODY", token: "ntn_SECRET",
    headers: { authorization: "Bearer SECRET" }, response: { private: "PRIVATE BODY" } }]));
  await f.latest.set("project", result([], "refresh_hierarchy"));
  const entries = (await f.history.load()).entries;
  assert.deepEqual(entries, [{ projectId: "project", pageId: "page", mode: "incremental", stage: "page_metadata",
    timestamp: "2026-11-01T00:00:01.000Z", httpStatus: 403, notionCode: "restricted_resource" }]);
  assert.equal((await f.latest.load()).runs[0].outcome, "success");
  for (const name of await fs.readdir(f.stateDirectory)) {
    assert.doesNotMatch(await fs.readFile(path.join(f.stateDirectory, name), "utf8"), /PRIVATE|SECRET|authorization|Bearer/);
  }
});
test("history is globally bounded and never invents HTTP evidence for inferred causes", async (t) => {
  const f = await fixture(t);
  const failure = { pageId: "page", stage: "page_processing", category: "inaccessible",
    notionCode: "ntn_SECRET", httpStatus: "404", response: "PRIVATE" };
  for (let i = 0; i < 3; i++) await f.history.append(`project-${i}`, result(Array(60).fill(failure)));
  const entries = (await f.history.load()).entries;
  assert.equal(entries.length, DIAGNOSTIC_LIMIT);
  assert.equal(entries[0].projectId, "project-1");
  assert.equal(entries.at(-1).projectId, "project-2");
  assert.equal(entries[0].httpStatus, undefined);
  assert.equal(entries[0].notionCode, undefined);
  assert.doesNotMatch(JSON.stringify(entries), /SECRET|PRIVATE/);
});
test("API evidence survives block incompleteness and hierarchy error classification", async () => {
  const error = Object.assign(new Error("PRIVATE"), { status: 404, code: "object_not_found" });
  const reader = new NotionReader({ maxRetries: 0, api: {
    async retrievePage({ pageId }) { return { id: pageId, properties: { title: { type: "title", title: [] } } }; },
    async listBlockChildren() { throw error; },
  } });
  await assert.rejects(reader.readPage("root"), (e) => e.httpStatus === 404 && e.notionCode === "object_not_found");
  const discovery = await new NotionHierarchyDiscovery({ reader }).discover("root");
  assert.equal(discovery.complete, false);
  assert.equal(discovery.failures[0].httpStatus, 404);
  assert.equal(discovery.failures[0].notionCode, "object_not_found");
  assert.doesNotMatch(JSON.stringify(discovery), /PRIVATE/);
});
