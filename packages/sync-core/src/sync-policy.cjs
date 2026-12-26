/*
 * Purpose: Determines allowed synchronization behavior from explicit current operating conditions.
 * Used by:
 *   - apps/desktop/main/src/sync-coordinator.cjs
 *   - tests/engine/sync-policy.test.cjs
 */
"use strict";

const { SYNC_MODES } = require("./sync-engine.cjs");
const { SCHEDULER_INTERVALS } = require("./sync-scheduler.cjs");

// Use committed coverage, never a latest-run success or root revision alone.
function selectSyncMode(state, now = Date.now(), intervals = SCHEDULER_INTERVALS) {
  if (!Number.isFinite(now)) throw new TypeError("Sync policy requires a finite timestamp.");
  const due = (value, interval) => {
    const committed = typeof value === "string" ? Date.parse(value) : NaN;
    return !Number.isFinite(committed) || committed > now || now - committed >= interval;
  };
  if (!Array.isArray(state?.authoritativeHierarchy) || state.authoritativeHierarchy.length === 0
    || state.lastHierarchyDiscovery?.complete !== true
    || due(state.lastFullReconciliationAt, intervals.fullMs)) return SYNC_MODES.FULL;
  if (due(state.lastHierarchyDiscovery.completedAt, intervals.hierarchyMs)) {
    return SYNC_MODES.REFRESH_HIERARCHY;
  }
  return SYNC_MODES.INCREMENTAL;
}

module.exports = { selectSyncMode };
