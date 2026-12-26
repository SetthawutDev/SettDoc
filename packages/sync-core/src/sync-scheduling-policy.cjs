/*
 * Purpose: Calculates scheduling eligibility from committed coverage rather than UI timer ticks.
 * Used by:
 *   - packages/sync-core/src/internal/sync-run/shared.cjs
 *   - packages/sync-core/src/sync-scheduler.cjs
 */
"use strict";

// Removal authority and successful scheduling coverage are separate evidence.
// Legacy incomplete markers contain only an attempt time, never valid coverage.
function successfulHierarchyAt(marker) {
  return marker?.complete === true ? marker.completedAt : marker?.successfulCompletedAt ?? null;
}

const MODES = ["incremental", "refresh_hierarchy", "full"];
const INTERVAL_KEYS = ["incrementalMs", "hierarchyMs", "fullMs"];

function automaticSchedule(state, intervals, notBefore, now) {
  const committed = [state.lastSuccessfulSyncAt, successfulHierarchyAt(state.lastHierarchyDiscovery), state.lastFullReconciliationAt];
  const deadlines = committed.map((value, index) => {
    const at = typeof value === "string" ? Date.parse(value) : NaN;
    return Number.isFinite(at) ? at + intervals[INTERVAL_KEYS[index]] : now;
  });
  return MODES.map((mode, index) => {
    const eligibleAt = Math.max(deadlines[index], notBefore[mode] ?? -Infinity);
    // A due Full suppresses smaller work even during its retry restriction.
    const blocked = mode !== "full" && deadlines[2] <= Math.max(now, eligibleAt);
    return { mode, eligibleAt: blocked ? null : eligibleAt,
      status: blocked ? "blocked" : eligibleAt <= now ? "due" : "scheduled" };
  });
}

function nextAutomaticSchedule(rows, now) {
  // Due work is admitted in policy order (Incremental before Hierarchy),
  // regardless of how long each deadline has been overdue.
  return rows.filter(row => row.eligibleAt !== null)
    .sort((a, b) => Math.max(now, a.eligibleAt) - Math.max(now, b.eligibleAt)
      || MODES.indexOf(a.mode) - MODES.indexOf(b.mode))[0];
}

module.exports = { successfulHierarchyAt, automaticSchedule, nextAutomaticSchedule };
