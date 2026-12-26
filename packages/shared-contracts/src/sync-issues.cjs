/*
 * Purpose: Sanitizes and classifies failure evidence before it crosses IPC or enters completed-run history.
 * Used by:
 *   - apps/desktop/main/src/sync-coordinator.cjs
 *   - apps/desktop/main/src/sync-ipc.cjs
 *   - apps/desktop/main/src/sync-runtime.cjs
 *   - packages/storage/src/latest-run-repository.cjs
 *   - packages/sync-core/src/internal/sync-run/shared.cjs
 *   - tests/engine/sync-reconciliation-engine.recovery.test.cjs
 *   - tests/integration/r05-sync-status.test.cjs
 *   - tests/integration/rel02-failure-classification.test.cjs
 *   - tests/integration/rel03-recovery.test.cjs
 */
"use strict";
// Only allowlisted evidence crosses IPC or is retained as latest-run history.
// Never persist exception messages, source content, absolute paths, or stack traces.
const KINDS = new Set(["ownership", "inaccessible", "cleanup", "unknown"]);
// Optional classification evidence; legacy issues without these fields stay valid.
const SCOPES = new Set(["run", "maintenance"]);
const CODES = new Set([
  "authentication_required", "network_failure", "asset_unavailable",
  "STORAGE_PERMISSION_DENIED", "STORAGE_WRITE_FAILED", "STORAGE_FULL",
  "NO_RETRY_AVAILABLE", "STORAGE_BUSY", "PROJECT_NOT_FOUND", "PROJECT_REMOVING", "APP_STOPPING", "INVALID_SYNC_REQUEST",
  "operation_failed", "STORAGE_UNAVAILABLE", "UNSAFE_PATH", "RECOVERY_REQUIRED",
  "CREDENTIAL_NOT_FOUND", "KEYCHAIN_UNAVAILABLE", "KEYCHAIN_OPERATION_FAILED", "NOTION_DISCONNECTED",
  "INVALID_MANIFEST", "INVALID_RECOVERY_STATE", "ACTIVE_WRITER", "ARCHIVE_EVIDENCE_CHANGED",
  "conflict", "ambiguous_recovery_state", "migration_required", "project_root_mismatch",
  "malformed_response", "invalid_response", "inaccessible", "rate_limited", "upstream_failure",
  "temporary_failure", "ownership_changed", "canceled",
  "ACTIVATION_FAILED", "COMMIT_INTERRUPTED", "INVALID_ASSET_CANDIDATE", "INVALID_ASSET_PLAN",
  "INVALID_CANDIDATE", "INVALID_CONFLICT_DECISION", "LOCAL_CONFLICT", "MANAGED_TARGET_COLLISION",
  "MISSING_ASSET_CANDIDATE", "PAGE_NOT_COMMITTED", "RELOCATION_FAILED", "STAGED_WRITE_INVALID",
  "UNMANAGED_TARGET_COLLISION", "invalid_source", "object_not_found", "restricted_resource",
  "retrieval_failed", "unexpected_local_edit", "unmanaged_target_collision", "managed_target_collision",
]);
const { errno } = require("node:os").constants;
function storageIssueCode(error) {
  // Read only structured OS/native evidence, including safely wrapped commit errors.
  for (let depth = 0, current = error; current && depth < 4; depth++, current = current.cause) {
    const code = current.code;
    if (["STORAGE_PERMISSION_DENIED", "STORAGE_WRITE_FAILED", "STORAGE_FULL"].includes(code)) return code;
    const native = current.name === "SafeFilesystemError" && Number.isInteger(current.systemError) ? current.systemError : null;
    if (["EACCES", "EPERM"].includes(code) || [errno.EACCES, errno.EPERM].includes(native)) return "STORAGE_PERMISSION_DENIED";
    if (["ENOSPC", "EDQUOT"].includes(code) || [errno.ENOSPC, errno.EDQUOT].includes(native)) return "STORAGE_FULL";
    if (code === "EROFS" || native === errno.EROFS) return "STORAGE_WRITE_FAILED";
    if ((code === "EIO" || native === errno.EIO) && ["publish_exclusive", "exchange_entries", "move_exclusive"].includes(current.operation)) return "STORAGE_WRITE_FAILED";
  }
  return null;
}
function issueFromError(error, scope = "run") {
  return { kind: scope === "maintenance" ? "cleanup" : "unknown", scope,
    code: storageIssueCode(error) ?? (CODES.has(error?.code) ? error.code : "operation_failed") };
}
const PAGE_ID = /^(?:[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i;
function safeRelativePath(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 512
    && !/[\\:\u0000-\u001f\u007f]/.test(value) && !value.startsWith("/")
    && value.endsWith(".md") && value.split("/").every((part) => part && part !== "." && part !== "..");
}
function safeIssues(issues) {
  if (!Array.isArray(issues)) return [];
  return issues.slice(0, 5).map((issue) => ({
    kind: KINDS.has(issue?.kind) ? issue.kind : "unknown",
    ...(safeRelativePath(issue?.relativePath) ? { relativePath: issue.relativePath } : {}),
    ...(typeof issue?.pageId === "string" && PAGE_ID.test(issue.pageId) ? { pageId: issue.pageId } : {}),
    ...(SCOPES.has(issue?.scope) ? { scope: issue.scope } : {}),
    ...(CODES.has(issue?.code) ? { code: issue.code } : {}),
  }));
}
function issuesFromResult(result) {
  if (result?.outcome === "success") return [];
  if (Array.isArray(result?.issues)) return safeIssues(result.issues);
  return safeIssues((Array.isArray(result?.failures) ? result.failures : []).slice(0, 5).map((failure) => ({
    kind: failure?.category === "ownership_changed" ? "ownership"
      : failure?.category === "inaccessible" ? "inaccessible" : "unknown",
    pageId: failure?.pageId,
    relativePath: failure?.relativePath,
    ...(CODES.has(failure?.recoveryCode) ? { code: failure.recoveryCode }
      : CODES.has(failure?.category) && !["ownership_changed", "inaccessible"].includes(failure.category) ? { code: failure.category } : {}),
    ...(!failure?.pageId || (typeof failure?.stage === "string" && failure.stage.startsWith("hierarchy_")) ? {
      scope: "run", code: CODES.has(failure?.recoveryCode) ? failure.recoveryCode : CODES.has(failure?.category) ? failure.category : "operation_failed",
    } : {}),
  })));
}
module.exports = { safeIssues, issuesFromResult, issueFromError, storageIssueCode };
