/*
 * Purpose: Builds bounded CLI results and safe failures while separating machine-readable output from diagnostics.
 * Used by:
 *   - apps/cli/src/main.cjs
 *   - tests/engine/agent-query-cli-arguments.test.cjs
 *   - tests/integration/agent-query-cli.test.cjs
 */
"use strict";

const { CliError } = require("./arguments.cjs");
const STORAGE_CODES = ["INVALID_PATH", "ROOT_UNAVAILABLE", "FILE_NOT_FOUND", "UNSAFE_PATH", "READ_FAILED",
  "INSPECTION_UNAVAILABLE", "SNAPSHOT_CHANGED", "RESOURCE_LIMIT"];
const PROJECT_CODES = ["INVALID_SETTINGS", "SETTINGS_NOT_FOUND", "INVALID_MANIFEST", "MANIFEST_NOT_FOUND",
  "INVALID_IDENTITY", "PROJECT_NOT_FOUND", "STORAGE_NOT_CONFIGURED", "INVALID_MIGRATION", "MIGRATION_PENDING",
  "PAGE_NOT_FOUND", "MANAGED_FILE_MISSING", "CONTENT_MISMATCH", "INVALID_MARKDOWN"];
const PAGE_CODES = ["INVALID_PAGE_ID", "PAGE_NOT_FOUND", "PAGE_NOT_SYNCED", "AMBIGUOUS_PAGE", "INCOMPLETE_PAGE_LOOKUP", "PAGE_RETRIEVAL_FAILED"];
const SEARCH_CODES = ["INVALID_QUERY", "INVALID_LIMIT", "SEARCH_RESOURCE_LIMIT", "KEYWORD_SEARCH_FAILED"];
const CLI_CODES = ["INVALID_ARGUMENTS", "INVALID_PAGE_ID", "INVALID_IDENTITY", "INVALID_QUERY", "INVALID_LIMIT",
  "INVALID_STATE_DIR", "PROFILE_REQUIRED", "INSPECTION_UNAVAILABLE", "CLI_FAILED", "OUTPUT_FAILED"];
const pick = (value, fields) => Object.fromEntries(fields.map((field) => [field, value[field]]));
const PAGE_FIELDS = ["projectId", "projectName", "pageId", "title", "titleSource", "path", "relativePath", "contentHash", "byteLength", "contentState"];

function pageDetails(error) {
  const details = error.details;
  if (!details) return null;
  if (error.code === "AMBIGUOUS_PAGE" && Array.isArray(details.candidates)) return {
    candidates: details.candidates.map((p) => pick(p, ["projectId", "name"])), matchesComplete: details.matchesComplete === true };
  if (error.code === "INCOMPLETE_PAGE_LOOKUP" && Array.isArray(details.blockedProjects)) return {
    blockedProjects: details.blockedProjects.map((p) => pick(p, ["projectId", "code", "retryable"])) };
  if (error.code === "PAGE_NOT_SYNCED" && Array.isArray(details.projects)) return {
    projects: details.projects.map((p) => pick(p, ["projectId", "name"])) };
  return null;
}

// Types are provided by the lazily loaded trusted services. Familiar codes on
// arbitrary errors do not establish provenance; messages are always reconstructed.
function classifyError(error, types = {}) {
  const entries = [[CliError, CLI_CODES], [types.ReadOnlyStorageError, STORAGE_CODES],
    [types.ReadOnlyProjectStorageError, PROJECT_CODES], [types.PageRetrievalError, PAGE_CODES],
    [types.KeywordSearchError, SEARCH_CODES], [types.ProjectCatalogError, ["PROJECT_CATALOG_FAILED"]]];
  for (const [Type, codes] of entries) if (Type && error instanceof Type && codes.includes(error.code)) {
    const clean = new Type(error.code, error.retryable === true);
    return { code: clean.code, message: clean.message, retryable: clean.retryable === true,
      details: Type === types.PageRetrievalError ? pageDetails(error) : null };
  }
  const clean = new CliError("CLI_FAILED");
  return { code: clean.code, message: clean.message, retryable: false, details: null };
}

function exitCode(error) {
  if (!error) return 0;
  if (["CLI_FAILED", "PROJECT_CATALOG_FAILED", "PAGE_RETRIEVAL_FAILED", "KEYWORD_SEARCH_FAILED", "OUTPUT_FAILED"].includes(error.code)) return 1;
  if (["INVALID_ARGUMENTS", "INVALID_PAGE_ID", "INVALID_QUERY", "INVALID_LIMIT", "INVALID_IDENTITY", "PROFILE_REQUIRED", "INVALID_STATE_DIR"].includes(error.code)) return 2;
  if (["PROJECT_NOT_FOUND", "PAGE_NOT_FOUND", "PAGE_NOT_SYNCED"].includes(error.code)) return 3;
  if (error.code === "AMBIGUOUS_PAGE") return 4;
  return 5;
}

function projectData(data) {
  return { projects: data.projects.map((row) => ({ ...pick(row, ["projectId", "name", "mirrorPath", "lastSuccessfulSyncAt", "lastSuccessfulSyncStatus"]),
    availability: pick(row.availability, ["status", "code", "retryable"]) })) };
}
function commandData(command, data) {
  if (command === "projects") return projectData(data);
  if (command === "page") return { page: { ...pick(data.page, PAGE_FIELDS), content: data.page.content } };
  return { ...pick(data, ["query", "projectId", "limit", "returned", "matchedPages", "matchedPagesRelation", "truncated"]),
    results: data.results.map((hit) => ({ ...pick(hit, PAGE_FIELDS), matchedIn: [...hit.matchedIn], match: pick(hit.match, ["line", "snippet"]) })) };
}
function incompleteError(error) {
  if (error?.code !== "INCOMPLETE_QUERY") throw new CliError("CLI_FAILED");
  return { code: "INCOMPLETE_QUERY", message: "The search did not cover every requested page; results are incomplete.",
    retryable: error.retryable === true, details: { omissions: error.omissions.map((item) => ({ ...pick(item, ["scope", "projectId", "code", "retryable"]),
      ...(Object.hasOwn(item, "pageId") ? { pageId: item.pageId } : {}) })),
      omissionsTotal: error.omissionsTotal, omissionsTruncated: error.omissionsTruncated } };
}

function display(value) {
  return String(value).replace(/\\/g, "\\\\").replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u206f]/g,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`);
}
function projectsText(data) {
  if (!data.projects.length) return "No registered projects in the selected profile.\n";
  return data.projects.map((row) => {
    const sync = { recorded: row.lastSuccessfulSyncAt, not_recorded: "not recorded (history unknown)",
      unavailable: "unavailable", invalid: "unavailable (invalid timestamp)" }[row.lastSuccessfulSyncStatus];
    return `${display(row.name)}\n  Project ID: ${display(row.projectId)}\n  Mirror: ${display(row.mirrorPath ?? "unavailable")}\n`
      + `  Local availability: ${display(row.availability.status)}${row.availability.code ? ` [${display(row.availability.code)}]` : ""}\n`
      + `  Last successful sync: ${display(sync)}\n`;
  }).join("\n");
}
function searchText(data, complete) {
  const blocks = data.results.map((hit) => `${display(hit.title)}\n  Project ID: ${display(hit.projectId)}\n  Page ID: ${display(hit.pageId)}\n`
    + `  Path: ${display(hit.path)}${hit.match.line === null ? " (title/metadata match)" : `:${hit.match.line}`}\n`
    + `  Snippet: ${display(hit.match.snippet)}\n  Matched in: ${hit.matchedIn.map(display).join(", ")}\n`);
  if (!blocks.length) blocks.push(complete ? "No matches in the inspected committed scope.\n" : "No verified matches returned; coverage is incomplete.\n");
  return blocks.join("\n") + `\nReturned: ${data.returned}; matching pages: ${data.matchedPagesRelation === "at_least" ? "at least " : ""}${data.matchedPages}; `
    + `coverage: ${complete ? "complete" : "incomplete"}; truncated: ${data.truncated ? "yes" : "no"}.\n`;
}
function errorText(error, args) {
  let text = `[${error.code}] ${error.message}\n`;
  const d = error.details;
  if (d?.candidates) {
    text += d.matchesComplete ? "Matching projects:\n" : "Known matching projects (lookup incomplete):\n";
    for (const p of d.candidates) text += `  ${display(p.projectId)}: ${display(p.name)}\n`;
    text += "Use --project PROJECT_ID to select a project.\n";
  }
  for (const p of d?.projects || []) text += `  ${display(p.projectId)}: ${display(p.name)}\n`;
  for (const p of d?.blockedProjects || []) text += `  ${display(p.projectId)}: [${display(p.code)}] retryable: ${p.retryable === true}\n`;
  if (d?.omissions) {
    text += `Omissions: ${d.omissionsTotal}${d.omissionsTruncated ? " (details capped)" : ""}\n`;
    for (const p of d.omissions) text += `  ${display(p.scope)} ${display(p.projectId)}${p.pageId == null ? "" : ` / ${display(p.pageId)}`}: [${display(p.code)}] retryable: ${p.retryable === true}\n`;
  }
  if (error.code === "SEARCH_RESOURCE_LIMIT") text += args.projectId === undefined
    ? "Use --project PROJECT_ID to narrow the inspected scope.\n" : "The requested project exceeds current search capacity.\n";
  return text;
}

// Prepare all data formatting/serialization before the last awaited guard.
// Only the observation timestamp and fixed envelope framing remain at publication.
function prepareOutput(args, { data = null, error = null, complete = false, profile = null } = {}) {
  const code = exitCode(error);
  if (args.json) {
    const prefix = JSON.stringify({ schemaVersion: 1, command: args.command, ok: error === null, complete });
    const suffix = JSON.stringify({ profile, data, warnings: [], error });
    return { code, publish: () => ({ stdout: `${prefix.slice(0, -1)},"observedAt":${JSON.stringify(new Date().toISOString())},${suffix.slice(1)}\n`, stderr: "" }) };
  }
  let stdout = "";
  if (data !== null) {
    if (args.command === "projects") stdout = projectsText(data);
    else if (args.command === "search") stdout = searchText(data, complete);
    else stdout = args.path ? `${data.page.path}\n` : Buffer.from(data.page.content, "utf8");
  }
  const stderr = error ? errorText(error, args) : "";
  return { code, publish: () => ({ stdout, stderr }) };
}

module.exports = { classifyError, exitCode, commandData, incompleteError, display, prepareOutput };
