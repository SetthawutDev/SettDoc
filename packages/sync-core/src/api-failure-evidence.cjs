/*
 * Purpose: Classifies structured upstream evidence into bounded, non-secret recovery causes.
 * Used by:
 *   - packages/storage/src/sync-diagnostic-repository.cjs
 *   - packages/sync-core/src/internal/sync-run/shared.cjs
 *   - packages/sync-core/src/notion-hierarchy-discovery.cjs
 *   - packages/sync-core/src/notion-reader.cjs
 */
"use strict";
// Copy only confirmed, structured API evidence. Never copy messages or bodies.
const API_CODES = new Set(["unauthorized", "restricted_resource", "object_not_found", "rate_limited",
  "invalid_json", "invalid_request_url", "invalid_request", "validation_error", "conflict_error",
  "internal_server_error", "service_unavailable", "database_connection_unavailable", "gateway_timeout"]);
function apiFailureEvidence(error) {
  const status = error?.httpStatus ?? error?.status;
  const code = error?.notionCode ?? error?.code;
  return {
    ...(Number.isInteger(status) && status >= 400 && status <= 599 ? { httpStatus: status } : {}),
    ...(API_CODES.has(code) ? { notionCode: code } : {}),
  };
}
module.exports = { apiFailureEvidence };
