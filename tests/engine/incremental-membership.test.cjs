/*
 * Purpose: Checks incremental membership behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { SyncEngine } = require("../../packages/sync-core/src/sync-engine.cjs");
const { createProjectHierarchy, planHierarchyPaths } = require("../../packages/sync-core/src/hierarchy-path-planner.cjs");
const now = "2026-11-01T00:00:00.000Z";
async function run(change) {
  const nodes = [{ pageId: "A", parentPageId: null, title: "A" },
    ...["B", "C"].map((pageId) => ({ pageId, parentPageId: "A", title: pageId }))];
  const targets = new Map(planHierarchyPaths(createProjectHierarchy({ pages: nodes })).pages.map((p) => [p.pageId, p.relativeMarkdownPath]));
  const project = { projectId: "project", rootPageId: "A", authoritativeHierarchy: nodes,
    lastHierarchyDiscovery: { completedAt: now, complete: true },
    content: ["A", "B", "C", "D"].map((pageId) => ({ pageId, revision: "r1", pageReferenceIds: [] })) };
  change(project);
  const calls = [];
  const storage = { async runExclusive(_root, operation) { return operation(); }, async load() { return { status: "ready", project,
    pages: ["A", "B", "C", "D"].map((pageId) => ({ valid: true,
      entry: { projectId: "project", pageId, targetRelativePath: targets.get(pageId) || "D/index.md", assets: [] } })) }; },
    async saveProjectState() { return { status: "committed" }; },
    async commitBundle() { throw new Error("Unchanged pages must not be written"); } };
  const engine = new SyncEngine({ storage, clock: () => now, reader: {
    async retrievePage(pageId) { calls.push(pageId); return { id: pageId, last_edited_time: "r1" }; },
    async readPage() { throw new Error("Unchanged pages must not be downloaded"); },
  }, assetRetriever: { async retrieve() { throw new Error("No assets expected"); } } });
  const result = await engine.run({ storageRoot: "/synthetic", projectId: "project", rootPageId: "A", mode: "incremental" });
  assert.deepEqual(result.removalCandidates, []);
  return { calls, result };
}
test("verified current membership uses A/B/C only in both Incremental phases", async () => {
  const { calls, result } = await run(() => {});
  assert.equal(result.outcome, "success");
  assert.deepEqual(calls, ["A", "B", "C"]);
});
for (const [label, change] of [
  ["missing hierarchy", (p) => { p.authoritativeHierarchy = []; p.lastHierarchyDiscovery = null; }],
  ["different project", (p) => { p.projectId = "other"; }],
  ["different root", (p) => { p.rootPageId = "other"; }],
  ["missing completion evidence", (p) => { p.lastHierarchyDiscovery = null; }],
  ["incomplete latest discovery", (p) => { p.lastHierarchyDiscovery.complete = false; }],
  ["stale success superseded by incomplete attempt", (p) => { p.lastHierarchyDiscovery = {
    complete: false, completedAt: now, successfulCompletedAt: "2026-10-01T00:00:00.000Z" }; }],
  ["invalid timestamp", (p) => { p.lastHierarchyDiscovery.completedAt = "bad"; }],
  ["future timestamp", (p) => { p.lastHierarchyDiscovery.completedAt = "2999-01-01T00:00:00.000Z"; }],
]) test(`${label} cannot exclude historical D`, async () => {
  const { calls } = await run(change);
  assert.ok(calls.includes("D"));
});
test("structurally invalid hierarchy fails safely before requesting or removing pages", async () => {
  const { calls, result } = await run((p) => { p.authoritativeHierarchy[1].parentPageId = "missing"; });
  assert.equal(result.outcome, "failed");
  assert.deepEqual(calls, []);
});
