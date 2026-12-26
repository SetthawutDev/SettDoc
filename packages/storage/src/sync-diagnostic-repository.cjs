/*
 * Purpose: Records bounded, sanitized sync diagnostics without storing credentials or page contents.
 * Used by:
 *   - packages/storage/src/latest-run-repository.cjs
 *   - tests/engine/sync-diagnostics.test.cjs
 *   - tests/integration/rel02-failure-classification.test.cjs
 */
"use strict";
const { AtomicAppState, exact, identity } = require("./atomic-app-state.cjs");
const { apiFailureEvidence } = require("../../sync-core/src/api-failure-evidence.cjs");
const LIMIT = 100;
const STAGES = new Set(["run", "storage_state", "hierarchy_discovery", "hierarchy_page_metadata",
  "hierarchy_block_traversal", "hierarchy_relationship", "path_planning", "ownership", "page_metadata",
  "safe_relocation", "conflict_persistence", "page_processing", "manifest_reconciliation_state"]);
const MODES = new Set(["incremental", "refresh_hierarchy", "full"]);
function timestamp(value) {
  return typeof value === "string" && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString() === value;
}
function safeId(value) {
  return typeof value === "string" && value.length <= 128 && /^[a-zA-Z0-9_-]+$/.test(value)
    && !/^(secret_|ntn_)/i.test(value);
}
function diagnostics(projectId, result) {
  if (!safeId(projectId) || !MODES.has(result.mode) || !timestamp(result.completedAt)) return [];
  return (result.failures || []).slice(-LIMIT).map((failure) => ({
    projectId,
    ...(safeId(failure.pageId) ? { pageId: failure.pageId } : {}),
    mode: result.mode,
    stage: STAGES.has(failure.stage) ? failure.stage : "run",
    timestamp: result.completedAt,
    ...apiFailureEvidence(failure),
  }));
}
// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function validate(value) {
  exact(value, ["schemaVersion", "entries"]);
  if (value.schemaVersion !== 1 || !Array.isArray(value.entries) || value.entries.length > LIMIT) throw new Error("Invalid diagnostics.");
  for (const entry of value.entries) {
    identity(entry.projectId);
    if (JSON.stringify(entry) !== JSON.stringify(diagnostics(entry.projectId, {
      mode: entry.mode, completedAt: entry.timestamp, failures: [entry],
    })[0])) throw new Error("Invalid diagnostic entry.");
  }
  return value;
}
class SyncDiagnosticRepository extends AtomicAppState {
  constructor(options) {
    super({ ...options, fileName: "sync-diagnostics.json", validate,
      empty: () => ({ schemaVersion: 1, entries: [] }) });
  }
  async append(projectId, result) {
    const entries = diagnostics(projectId, result);
    if (!entries.length) return;
    return this.mutate((value) => ({ schemaVersion: 1, entries: [...value.entries, ...entries].slice(-LIMIT) }));
  }
}
module.exports = { SyncDiagnosticRepository, DIAGNOSTIC_LIMIT: LIMIT };
