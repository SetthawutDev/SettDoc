"use strict";
const { timestamp, validateWidgetSnapshot } = require("../../../../packages/shared-contracts/src/widget-status.cjs");

function aggregateWidgetStatus({ settings, projects = [], operationalError = false, applicationState = "running", now = new Date().toISOString() }) {
  const snapshot = { schemaVersion: 1, status: "unavailable", projectCount: settings?.projects?.length ?? null,
    lastSuccessfulSyncAt: null, generatedAt: now, validUntil: new Date(Date.parse(now) + 300_000).toISOString(), applicationState };
  if (!settings || projects.length !== settings.projects.length) return validateWidgetSnapshot(snapshot);
  let unknown = false;
  const successes = [];
  for (const project of projects) {
    const run = project.latestResult;
    const committed = project.lastSuccessfulSyncAt;
    if (committed !== null && committed !== undefined && (!timestamp(committed) || committed > now)) unknown = true;
    if (run && (!timestamp(run.startedAt) || !timestamp(run.completedAt) || run.startedAt > run.completedAt || run.completedAt > now
      || !["success", "partial_success", "failed", "canceled"].includes(run.outcome))) unknown = true;
    // A manifest timestamp inside a failed/canceled/partial final run isn't proof
    // of a successful terminal run (e.g. a later removal/cancellation failed).
    if (run?.outcome === "success" && ["full", "incremental"].includes(run.mode)
      && timestamp(run.completedAt) && run.completedAt <= now
      && !["failed", "inaccessible", "conflicted"].some(key => (run.summary?.[key] ?? 0) > 0)) successes.push(run.completedAt);
    else if (timestamp(committed) && committed <= now && (!run || timestamp(run.startedAt) && committed < run.startedAt)) successes.push(committed);
  }
  snapshot.lastSuccessfulSyncAt = successes.sort().at(-1) ?? null;
  if (projects.length === 0) snapshot.status = "not_configured";
  else if (applicationState === "running" && projects.some(p => ["syncing", "canceling"].includes(p.activity))) snapshot.status = "syncing";
  else if (projects.some(p => p.activity !== "idle")) snapshot.status = "unavailable";
  else if (settings.globallyPaused) snapshot.status = "paused";
  else if (operationalError || projects.some(p => p.operationalError || p.latestResult?.outcome === "failed")) snapshot.status = "error";
  else if (projects.some(p => p.hasUnresolvedConflict === true || p.latestResult?.outcome === "partial_success"
    || (p.latestResult?.summary?.conflicted ?? 0) > 0)) snapshot.status = "attention";
  else if (unknown || projects.some(p => !p.known || typeof p.hasUnresolvedConflict !== "boolean")) snapshot.status = "unavailable";
  else if (settings.projects.some(p => p.paused)) snapshot.status = "paused";
  else if (projects.some(p => p.hasCommittedState !== true || !timestamp(p.lastSuccessfulSyncAt) || p.latestResult?.outcome !== "success"
    || !["full", "incremental"].includes(p.latestResult?.mode)
    || !timestamp(p.latestResult?.completedAt)
    || ["failed", "inaccessible", "conflicted"].some(key => (p.latestResult?.summary?.[key] ?? 0) > 0))) snapshot.status = "not_synced";
  else snapshot.status = "synced";
  return validateWidgetSnapshot(snapshot);
}
module.exports = { aggregateWidgetStatus };
