/*
 * Purpose: Checks sync policy behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { selectSyncMode } = require("../../packages/sync-core/src/sync-policy.cjs");
const { SCHEDULER_INTERVALS: intervals } = require("../../packages/sync-core/src/sync-scheduler.cjs");
const now = Date.parse("2026-10-01T12:00:00Z");
const at = (age) => new Date(now - age).toISOString();
const recent = {
  authoritativeHierarchy: [{ pageId: "root", parentPageId: null, title: "Root" }],
  lastHierarchyDiscovery: { complete: true, completedAt: at(0) },
  lastFullReconciliationAt: at(0),
};
for (const [name, state, mode] of [
  ["first sync", null, "full"],
  ["missing state", {}, "full"],
  ["empty authoritative hierarchy", { ...recent, authoritativeHierarchy: [] }, "full"],
  ["no completed discovery", { ...recent, lastHierarchyDiscovery: null }, "full"],
  ["incomplete discovery", { ...recent, lastHierarchyDiscovery: { complete: false, completedAt: at(0) } }, "full"],
  ["normal incremental", recent, "incremental"],
  ["hierarchy just before due", { ...recent, lastHierarchyDiscovery: { complete: true, completedAt: at(intervals.hierarchyMs - 1) } }, "incremental"],
  ["hierarchy boundary", { ...recent, lastHierarchyDiscovery: { complete: true, completedAt: at(intervals.hierarchyMs) } }, "refresh_hierarchy"],
  ["full just before due", { ...recent, lastFullReconciliationAt: at(intervals.fullMs - 1) }, "incremental"],
  ["full boundary", { ...recent, lastFullReconciliationAt: at(intervals.fullMs) }, "full"],
  ["full overrides due hierarchy", { ...recent, lastFullReconciliationAt: at(intervals.fullMs), lastHierarchyDiscovery: { complete: true, completedAt: at(intervals.hierarchyMs) } }, "full"],
  ["missing full timestamp", { ...recent, lastFullReconciliationAt: null }, "full"],
  ["invalid full timestamp", { ...recent, lastFullReconciliationAt: "invalid" }, "full"],
  ["clock moved backwards", { ...recent, lastFullReconciliationAt: at(-1) }, "full"],
  ["failed run does not replace committed evidence", { ...recent, outcome: "failed" }, "incremental"],
  ["partial run does not replace committed evidence", { ...recent, outcome: "partial_success" }, "incremental"],
  ["partial first run", { ...recent, lastFullReconciliationAt: null, outcome: "partial_success" }, "full"],
]) {
  test(`routine policy: ${name}`, () => {
    const before = JSON.stringify(state);
    assert.equal(selectSyncMode(state, now), mode);
    assert.equal(JSON.stringify(state), before);
  });
}
test("routine policy reuses configured cadence", () => {
  assert.equal(selectSyncMode({ ...recent, lastFullReconciliationAt: at(10) }, now,
    { ...intervals, fullMs: 10 }), "full");
});
test("invalid clock cannot silently choose incremental", () => {
  assert.throws(() => selectSyncMode(recent, NaN), TypeError);
});
