/*
 * Purpose: Checks sync progress behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { SyncEngine } = require("../../packages/sync-core/src/sync-engine.cjs");
const { createNormalizedPage } = require("../../packages/sync-core/src/normalized-page.cjs");
const { planHierarchyPaths } = require("../../packages/sync-core/src/hierarchy-path-planner.cjs");

function harness(ids, statuses = {}) {
  const nodes = ids.map((pageId, index) => ({ pageId, parentPageId: index === 0 ? null : ids[0], title: pageId }));
  const plan = planHierarchyPaths({ pages: nodes });
  const entries = plan.pages.map((page) => ({
    valid: true,
    entry: { projectId: "project", pageId: page.pageId, targetRelativePath: page.relativeMarkdownPath,
      ...(statuses[page.pageId] === "conflict" ? { conflict: { state: "pending" } } : {}) },
  }));
  const engine = new SyncEngine({
    reader: {
      async retrievePage(id) {
        if (["failed", "inaccessible"].includes(statuses[id])) {
          throw Object.assign(new Error("Page unavailable."), { code: statuses[id] === "failed" ? "temporary_failure" : "inaccessible" });
        }
        return { id, last_edited_time: statuses[id] === "committed" ? "r2" : "r1" };
      },
      async readPage(pageId) { return createNormalizedPage({ pageId, title: pageId, blocks: [] }); },
    },
    hierarchyDiscovery: { async discover() { return { rootPageId: ids[0], nodes, complete: true, failures: [] }; } },
    assetRetriever: { async retrieve() { throw new Error("No assets expected."); } },
    storage: {
      async runExclusive(_root, operation) { return operation(); },
      async load() { return { status: "ready", pages: entries, project: {
        projectId: "project", rootPageId: ids[0], authoritativeHierarchy: nodes,
        content: ids.map((pageId) => ({ pageId, revision: "r1", pageReferenceIds: [] })),
      } }; },
      async commitBundle() { return { status: "committed" }; },
      async saveProjectState() { return { status: "committed" }; },
    },
  });
  return { engine, request: { projectId: "project", rootPageId: ids[0], storageRoot: "/fake", mode: "incremental" } };
}

test("terminal committed, unchanged, conflict, failed and inaccessible pages all advance real progress", async () => {
  const h = harness(["root", "conflict", "failed", "inaccessible", "unchanged"], {
    root: "committed", conflict: "conflict", failed: "failed", inaccessible: "inaccessible",
  });
  const progress = [];
  const result = await h.engine.run({ ...h.request, onProgress: (value) => progress.push(value) });
  assert.deepEqual(progress.filter((value) => "total" in value).map((value) => [value.completed, value.total]),
    [[0, 5], [1, 5], [2, 5], [3, 5], [4, 5], [5, 5]]);
  for (const status of ["committed", "unchanged", "conflict", "failed", "inaccessible"]) {
    assert.ok(result.pages.some((page) => page.status === status), status);
  }
});

test("Full discovery is indeterminate until the page set is known", async () => {
  const h = harness(["root"]);
  const progress = [];
  const result = await h.engine.run({ ...h.request, mode: "full", onProgress: (value) => progress.push(value) });
  assert.equal(result.outcome, "success");
  assert.deepEqual(progress, [
    { stage: "Discovering pages…" },
    { completed: 0, total: 1, stage: "Synchronizing pages…" },
    { completed: 1, total: 1, stage: "Synchronizing pages…" },
  ]);
});

test("cancellation reports bounded monotonic progress and does not count interrupted pages", async () => {
  const h = harness(["root", "child"]);
  const controller = new AbortController();
  const progress = [];
  const result = await h.engine.run({ ...h.request, signal: controller.signal, onProgress(value) {
    progress.push(value);
    if (value.completed === 1) controller.abort();
  } });
  assert.equal(result.outcome, "canceled");
  assert.deepEqual(progress.filter((value) => "total" in value).map((value) => [value.completed, value.total]), [[0, 2], [1, 2]]);
});

test("progress observer errors cannot turn safe page processing into a failure", async () => {
  const h = harness(["root"]);
  const result = await h.engine.run({ ...h.request, onProgress() { throw new Error("Observer failed."); } });
  assert.equal(result.outcome, "success");
});
