/*
 * Purpose: Persists the latest completed run without treating interrupted in-memory work as restored active jobs.
 * Used by:
 *   - apps/desktop/main/src/sync-coordinator.cjs
 *   - tests/engine/sync-diagnostics.test.cjs
 *   - tests/integration/desktop-project-removal.test.cjs
 *   - tests/integration/desktop-runtime-storage-policy.test.cjs
 *   - tests/integration/desktop-sync-coordinator.test.cjs
 *   - tests/integration/r05-sync-status.test.cjs
 *   - tests/integration/rel02-failure-classification.test.cjs
 *   - tests/integration/rel03-recovery.test.cjs
 *   - tests/integration/restart-recovery.test.cjs
 */
"use strict";
const { AtomicAppState, exact, identity } = require("./atomic-app-state.cjs");
const { safeIssues, issuesFromResult } = require("../../shared-contracts/src/sync-issues.cjs");
const { SyncDiagnosticRepository } = require("./sync-diagnostic-repository.cjs");
const COUNTS = ["committed", "relocated", "unchanged", "failed", "inaccessible", "conflicted"];
// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function validateLatestRuns(value) {
  exact(value, ["schemaVersion", "runs"]);
  if (value.schemaVersion !== 1 || !Array.isArray(value.runs)) throw new Error("Invalid latest runs.");
  const seen = new Set();
  for (const run of value.runs) {
    exact(run, ["projectKey", "mode", "outcome", "startedAt", "completedAt", "summary", ...(Object.hasOwn(run, "issues") ? ["issues"] : [])]);
    if (Object.hasOwn(run, "issues") && JSON.stringify(run.issues) !== JSON.stringify(safeIssues(run.issues))) throw new Error("Invalid issues.");
    identity(run.projectKey);
    if (seen.has(run.projectKey)) throw new Error("Duplicate latest run.");
    seen.add(run.projectKey);
    if (!["incremental", "refresh_hierarchy", "full"].includes(run.mode)
      || !["success", "partial_success", "failed", "canceled"].includes(run.outcome)) throw new Error("Invalid terminal run.");
    for (const field of ["startedAt", "completedAt"]) {
      if (typeof run[field] !== "string" || !Number.isFinite(Date.parse(run[field]))
        || new Date(run[field]).toISOString() !== run[field]) throw new Error("Invalid timestamp.");
    }
    if (run.completedAt < run.startedAt) throw new Error("Invalid time order.");
    exact(run.summary, COUNTS);
    for (const count of Object.values(run.summary)) if (!Number.isSafeInteger(count) || count < 0) throw new Error("Invalid count.");
  }
  return value;
}
function safeLatestRun(projectKey, result) {
  const run = { projectKey, mode: result.mode, outcome: result.outcome,
    startedAt: result.startedAt, completedAt: result.completedAt,
    issues: issuesFromResult(result),
    summary: Object.fromEntries(COUNTS.map((field) => [field, result.summary?.[field] ?? 0])) };
  validateLatestRuns({ schemaVersion: 1, runs: [run] });
  return run;
}
class LatestRunRepository extends AtomicAppState {
  constructor(options) {
    super({ ...options, fileName: "latest-runs.json", validate: validateLatestRuns, empty: () => ({ schemaVersion: 1, runs: [] }) });
    this.diagnostics = new SyncDiagnosticRepository(options);
  }
  async load() {
    try { return await super.load(); }
    catch (error) {
      if (error.code) throw error;
      return { schemaVersion: 1, runs: [] };
    }
  }
  async set(projectKey, result) {
    const run = safeLatestRun(projectKey, result);
    // Malformed non-safety history can be replaced only after a real terminal run.
    const saved = await this.mutate((value) => ({ schemaVersion: 1, runs: [...value.runs.filter((item) => item.projectKey !== projectKey), run] }));
    await this.diagnostics.append(projectKey, result);
    return saved;
  }
  remove(projectKey) { return this.mutate((value) => ({ schemaVersion: 1, runs: value.runs.filter((run) => run.projectKey !== projectKey) })); }
  retain(projectKeys) { return this.mutate((value) => ({ schemaVersion: 1, runs: value.runs.filter((run) => projectKeys.has(run.projectKey)) })); }
}
module.exports = { LatestRunRepository, validateLatestRuns, safeLatestRun };
