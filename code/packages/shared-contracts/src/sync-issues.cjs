"use strict";
// Only allowlisted evidence crosses IPC or is retained as latest-run history.
// Never persist exception messages, source content, absolute paths, or stack traces.
const KINDS = new Set(["ownership", "inaccessible", "cleanup", "unknown"]);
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
  })));
}
module.exports = { safeIssues, issuesFromResult };
