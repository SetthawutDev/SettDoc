/*
 * Purpose: Projects backend scheduling eligibility into read-only countdown snapshots.
 * Used by:
 *   - apps/desktop/main/src/sync-coordinator.cjs
 *   - tests/engine/scheduling-metadata.test.cjs
 *   - tests/integration/desktop-sync-schedule.test.cjs
 */
"use strict";

// Read-only projection of SyncScheduler.enqueueDueWork eligibility, rather than
// the manual-request policy in selectSyncMode. Never evaluates or enqueues work.
const MODES = ["incremental", "refresh_hierarchy", "full"];
const INTERVAL_KEYS = ["incrementalMs", "hierarchyMs", "fullMs"];

async function readSyncSchedule(scheduler, activeRuns = new Map()) {
  const rows = MODES.map((mode, index) => ({
    mode, intervalMs: scheduler.intervals[INTERVAL_KEYS[index]],
    eligibleAt: null, status: "unavailable",
  }));
  const unavailable = () => ({ status: "unavailable", activeMode: null, nextMode: null, schedules: rows, projects: [] });
  try {
    const projects = await scheduler.projectProvider.listProjects();
    if (!projects.length || scheduler.quiescing) return unavailable();
    const globalPaused = await scheduler.readGlobalAutomaticPaused();
    const states = await Promise.all(projects.map(async (project) => {
      try {
        const paused = globalPaused || await scheduler.readProjectAutomaticPaused(project.projectId);
        return { project, paused, state: paused ? null : await scheduler.projectProvider.getCommittedState(project) };
      } catch { return { project, unavailable: true }; }
    }));
    const clock = typeof scheduler.clock === "function" ? scheduler.clock() : scheduler.clock.now();
    const now = clock instanceof Date ? clock.getTime() : typeof clock === "string" ? Date.parse(clock) : clock;
    if (!Number.isFinite(now)) return unavailable();
    let activeMode = null;
    const projectSchedules = [];
    const candidates = MODES.map(() => []);
    for (const { project, paused, state, unavailable: failed } of states) {
      const id = project.projectId;
      // A coordinator reservation owns the writer even while Auto policy is
      // still being read. A scheduler job may be waiting on that reservation;
      // its requested mode is not evidence of the executing mode.
      const active = activeRuns.has(id) ? activeRuns.get(id).mode : scheduler.active.get(id)?.mode;
      const busy = activeRuns.has(id) || scheduler.active.has(id);
      if (MODES.includes(active)) activeMode ??= active;
      const pending = scheduler.pending.filter((job) => job.projectId === id && (!paused || job.source === "manual"));
      const policyRows = scheduler.automaticSchedule(id, state || {}, now);
      const coveringFull = active === "full" || pending.some((job) => job.mode === "full");
      const projectRows = [];
      MODES.forEach((mode, index) => {
        let status, eligibleAt = null;
        if (active === mode) status = "syncing";
        else if (pending.some((job) => job.mode === mode)) { status = "queued"; eligibleAt = now; }
        else if (paused) status = "paused";
        else if (failed) status = "unavailable";
        else if (busy || (mode !== "full" && coveringFull)) status = "blocked";
        else {
          ({ eligibleAt, status } = policyRows[index]);
        }
        candidates[index].push({ status, eligibleAt });
        projectRows.push({ mode, status, eligibleAt });
      });
      const nextQueuedJob = scheduler.selectNextJob(pending);
      const queued = projectRows.find((row) => row.mode === nextQueuedJob?.mode);
      const next = queued ?? scheduler.nextAutomaticSchedule(projectRows, now);
      projectSchedules.push({
        projectKey: id,
        status: busy ? "running" : queued ? "waiting" : paused ? "paused" : failed ? "unavailable" : next?.status ?? "unavailable",
        activeMode: active ?? null,
        activeSource: busy ? (scheduler.active.get(id)?.source === "manual" ? "manual" : "automatic") : null,
        nextMode: next?.mode ?? null,
        eligibleAt: next?.eligibleAt ?? null,
      });
    }
    rows.forEach((row, index) => {
      const eligible = candidates[index].filter((candidate) => candidate.eligibleAt !== null)
        .sort((a, b) => a.eligibleAt - b.eligibleAt || Number(b.status === "queued") - Number(a.status === "queued"));
      const selected = eligible[0] ?? candidates[index].find((candidate) => candidate.status === "syncing")
        ?? candidates[index].find((candidate) => candidate.status === "unavailable")
        ?? candidates[index].find((candidate) => candidate.status === "blocked") ?? candidates[index][0];
      Object.assign(row, selected);
    });
    const next = scheduler.nextAutomaticSchedule(rows, now);
    return {
      status: globalPaused ? "paused"
        : states.every((item) => item.unavailable || item.paused) && states.some((item) => item.unavailable) ? "unavailable" : "running",
      activeMode, nextMode: next?.mode ?? null, schedules: rows, projects: projectSchedules,
    };
  } catch { return unavailable(); }
}

module.exports = { readSyncSchedule };
