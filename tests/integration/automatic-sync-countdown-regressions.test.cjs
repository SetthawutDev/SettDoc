/*
 * Purpose: Checks automatic sync countdown regressions behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
// Owner-requirement regressions for the confirmed scheduling defects.
const test = require("node:test");
const assert = require("node:assert/strict");
const { fixture, T, I, observations } = require("../helpers/automatic-sync-qa.cjs");

test("REGRESSION: failed automatic hierarchy cannot use an incomplete attempt as successful 15-minute coverage", async t => {
  const h = await fixture(t, "failed_hierarchy_retry");
  await h.coverage(0, { hierarchy: T - I.hierarchyMs });
  const before = await h.read();
  h.fail.add("p0"); await h.c.evaluate(); await h.c.whenIdle();
  const result = h.c.getProjectState("p0").latestResult;
  assert.notEqual(result.outcome, "success");
  const coverage = await h.read(), failedAt = h.now, after = await h.sample("afterFailure");
  assert.equal(coverage.lastSuccessfulSyncAt, before.lastSuccessfulSyncAt);
  assert.equal(coverage.lastFullReconciliationAt, before.lastFullReconciliationAt);
  assert.equal(coverage.lastHierarchyDiscovery.complete, false);
  assert.equal(coverage.lastHierarchyDiscovery.successfulCompletedAt, before.lastHierarchyDiscovery.completedAt);
  const expectedRetry = failedAt + I.failureRetryMs;
  h.fail.delete("p0"); h.setTime(expectedRetry); await h.c.evaluate(); await h.c.whenIdle();
  await h.sample("atRetry");
  observations.failed_hierarchy_retry.coverage = coverage;
  observations.failed_hierarchy_retry.expectedRetry = expectedRetry;
  observations.failed_hierarchy_retry.actualHierarchyEligibility = after.schedules.find(row => row.mode === "refresh_hierarchy").eligibleAt;
  assert.equal(after.schedules.find(row => row.mode === "refresh_hierarchy").eligibleAt, expectedRetry,
    "failed hierarchy should retry after the existing 5-minute restriction; an incomplete attempt is not successful coverage");
  assert.deepEqual(h.calls.map(call => call.mode), ["refresh_hierarchy", "incremental", "refresh_hierarchy"]);
  assert.equal(h.c.getProjectState("p0").latestResult.outcome, "success");
});

test("REGRESSION: displayed next automatic type agrees with the first operation actually selected when smaller modes are overdue", async t => {
  const h = await fixture(t, "overdue_display_order");
  await h.coverage(0, { incremental: T - I.incrementalMs - 1000, hierarchy: T - I.hierarchyMs - 120000 });
  const before = await h.sample("beforeEvaluation");
  await h.c.evaluate(); await h.c.whenIdle(); await h.sample("completed");
  assert.deepEqual(h.calls.map(call => call.mode), ["incremental", "refresh_hierarchy"], "retain existing approved dispatch order");
  observations.overdue_display_order.displayedMode = before.projects[0].nextMode;
  observations.overdue_display_order.actualFirstMode = h.calls[0].mode;
  assert.equal(before.projects[0].nextMode, h.calls[0].mode, "the card's next mode should describe the actual next automatic operation");
});

test("automatic hierarchy cancellation retains coverage and applies only its existing retry restriction", async t => {
  const h = await fixture(t, "canceled_hierarchy_retry");
  await h.coverage(0, { hierarchy: T - I.hierarchyMs });
  const before = await h.read();
  let entered, release;
  const started = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  h.setOnFetch(async () => { entered(); await gate; });
  await h.c.evaluate(); await started;
  h.c.cancelProject("p0"); release(); await h.c.whenIdle();
  assert.equal(h.c.getProjectState("p0").latestResult.outcome, "canceled");
  const coverage = await h.read();
  assert.equal(coverage.lastHierarchyDiscovery.complete, false);
  assert.equal(coverage.lastHierarchyDiscovery.successfulCompletedAt, before.lastHierarchyDiscovery.completedAt);
  assert.equal(coverage.lastSuccessfulSyncAt, before.lastSuccessfulSyncAt);
  assert.equal(coverage.lastFullReconciliationAt, before.lastFullReconciliationAt);
  const snapshot = await h.sample("canceled");
  assert.equal(snapshot.schedules[1].eligibleAt, h.now + I.failureRetryMs);
  assert.equal(snapshot.schedules[0].eligibleAt, T + I.incrementalMs);
  assert.equal(snapshot.schedules[2].eligibleAt, T + I.fullMs);
});
