/*
 * Purpose: Parses CLI requests and rejects ambiguous profile or command choices before storage is opened.
 * Used by:
 *   - apps/cli/src/main.cjs
 *   - apps/cli/src/output.cjs
 *   - apps/cli/src/runtime-context.cjs
 *   - tests/engine/agent-query-cli-arguments.test.cjs
 */
"use strict";

const { parseArgs } = require("node:util");
const { isAbsolute } = require("node:path");

const COMMANDS = new Set(["projects", "page", "search"]);
const OPTIONS = { "state-dir": { type: "string" }, project: { type: "string" }, limit: { type: "string" },
  json: { type: "boolean" }, path: { type: "boolean" }, help: { type: "boolean" }, version: { type: "boolean" } };
const MESSAGES = Object.freeze({
  INVALID_ARGUMENTS: "Invalid command arguments. Use --help for usage.",
  INVALID_PAGE_ID: "A complete Notion page ID is required.",
  INVALID_IDENTITY: "A stable project or page identity is required.",
  INVALID_QUERY: "A nonempty literal phrase of at most 512 code points without controls is required.",
  INVALID_LIMIT: "A result limit from 1 through 100 is required.",
  INVALID_STATE_DIR: "Select an absolute application userData directory without traversal or controls.",
  PROFILE_REQUIRED: "An explicit --state-dir is required. Packaged default-profile selection is not yet verified.",
  INSPECTION_UNAVAILABLE: "Native read-only filesystem inspection is unavailable.",
  CLI_FAILED: "The command could not be completed safely.",
  OUTPUT_FAILED: "Command output could not be written.",
});
class CliError extends Error {
  constructor(code) {
    super(MESSAGES[code] || MESSAGES.CLI_FAILED);
    this.code = Object.hasOwn(MESSAGES, code) ? code : "CLI_FAILED";
    this.retryable = false;
  }
}
const invalid = (code = "INVALID_ARGUMENTS") => { throw new CliError(code); };

// Used only for error-envelope routing when strict parseArgs rejects the input.
// Equals values and operands after -- must never activate JSON mode.
function identifyInvocation(argv) {
  let json = false, first;
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--") { first ??= argv[i + 1]; break; }
    if (token === "--json") json = true;
    if (token.startsWith("--")) {
      const name = token.slice(2);
      if (OPTIONS[name]?.type === "string" && argv[i + 1] !== undefined && !argv[i + 1].startsWith("-")) i++;
    } else if (!token.startsWith("-")) first ??= token;
  }
  return { json, command: COMMANDS.has(first) ? first : null };
}

function parseArguments(argv) {
  let parsed;
  try { parsed = parseArgs({ args: argv, options: OPTIONS, strict: true, allowPositionals: true, tokens: true }); }
  catch { invalid(); }
  const { values: v, positionals: p, tokens } = parsed, seen = new Set();
  for (const token of tokens) if (token.kind === "option") {
    if (seen.has(token.name)) invalid();
    seen.add(token.name);
    if (OPTIONS[token.name].type === "string" && !token.value) invalid();
  }
  const command = p[0] ?? null, operands = p.slice(1);
  if (command !== null && !COMMANDS.has(command)) invalid();
  if (v.project !== undefined && !["page", "search"].includes(command)) invalid();
  if (v.limit !== undefined && command !== "search") invalid();
  if (v.path && command !== "page") invalid();
  if ((v.path && v.json) || (v.help && (v.json || v.version)) || (v.version && v.json)) invalid();
  if (v.version) {
    if (p.length || seen.size !== 1) invalid();
    return { action: "version", command: null, json: false };
  }
  if (operands.length > (command === "projects" || command === null ? 0 : 1)) invalid();
  if (v.help || argv.length === 0) return { action: "help", command, json: false };
  if (!command || (command !== "projects" && operands.length !== 1)) invalid();
  if (command === "page" && (operands[0].trim() !== operands[0]
    || !/^(?:[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i.test(operands[0]))) invalid("INVALID_PAGE_ID");
  if (v.project !== undefined && (v.project.length > 256 || v.project.trim() !== v.project
    || v.project === "." || v.project === ".." || /[\u0000-\u001f\u007f-\u009f/\\\p{Cs}]/u.test(v.project))) invalid("INVALID_IDENTITY");
  if (command === "search" && (!operands[0].trim() || [...operands[0]].length > 512
    || /[\u0000-\u001f\u007f-\u009f\u2028\u2029\p{Cs}]/u.test(operands[0]))) invalid("INVALID_QUERY");
  if (v.limit !== undefined && (/\D/.test(v.limit) || Number(v.limit) < 1 || Number(v.limit) > 100)) invalid("INVALID_LIMIT");
  if (v["state-dir"] !== undefined && (!isAbsolute(v["state-dir"]) || v["state-dir"].trim() !== v["state-dir"]
    || /[\u0000-\u001f\u007f-\u009f\p{Cs}]/u.test(v["state-dir"])
    || v["state-dir"].split("/").some((part) => part === "." || part === ".."))) invalid("INVALID_STATE_DIR");
  return { action: "query", command, json: v.json === true, stateDirectory: v["state-dir"],
    projectId: v.project, pageId: command === "page" ? operands[0] : undefined,
    query: command === "search" ? operands[0] : undefined, limit: v.limit === undefined ? 20 : Number(v.limit), path: v.path === true };
}

function helpText(command = null) {
  const usage = { projects: "projects [--json]", page: "page PAGE_ID [--project PROJECT_ID] [--path | --json]",
    search: "search QUERY [--project PROJECT_ID] [--limit N] [--json]" };
  return `Usage: settdoc [--state-dir ABSOLUTE_DIRECTORY] ${usage[command] || "COMMAND [OPTIONS]"}

Read locally committed SettDoc mirrors. Queries work without the desktop running.

Commands:
  projects                    List registered projects and local availability
  page PAGE_ID                Print verified Markdown exactly as stored
  page PAGE_ID --path          Print its verified absolute path
  search QUERY                Search a case-insensitive literal phrase

Options:
  --state-dir DIRECTORY       Select an existing application userData profile
                             Required in source development and for QA profiles
  --project PROJECT_ID        Restrict page/search to one registered project
  --limit N                   Search result count, 1–100 (default 20)
  --path                      Page only: print the verified absolute path
  --json                      One schemaVersion:1 JSON response, including failures
  --help                      Show top-level or command help
  --version                   Show application version (standalone)

Examples:
  settdoc --state-dir /absolute/existing/user-data projects --json
  settdoc --state-dir /absolute/existing/user-data page 11111111111111111111111111111111 --path
  settdoc --state-dir /absolute/existing/user-data search "release notes" --project 22222222222222222222222222222222
  settdoc --state-dir /absolute/existing/user-data search -- "-keyword"

Use full UUID page IDs and exact registered project IDs; names, URLs and prefixes
are not identities. Options may precede or follow the command. Use --name=value
for an option-looking value, or -- before dash-leading positional operands.
Raw page mode preserves stored UTF-8 text exactly, including line endings and BOM.
Raw path mode prints the verified path plus LF. Human diagnostics use stderr.
JSON preserves original fields; incomplete search has ok:false and qualified data.

Global search scans its full scope even with --limit 1. Use --project to narrow it.
Incomplete search exits 5. A search resource-limit failure returns no results.
Paths are observed locations and may change after the command finishes.
Exit codes: 0 complete/help/version; 1 internal/output; 2 usage/profile selection;
3 local absence; 4 ambiguous page (use --project); 5 storage/coverage/resource failure.
Closed pipes exit 141; SIGINT/SIGTERM exit 130/143.

Select application userData, not the mirror mainFolder. --qa is unsupported.
Use the existing QA launch's user-data directory explicitly; no profile fallback.
The installed bundle launcher also requires --state-dir for profile isolation.
Automatic production selection remains disabled pending Electron profile parity.
`;
}

module.exports = { CliError, parseArguments, identifyInvocation, helpText };
