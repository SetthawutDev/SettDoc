/*
 * Purpose: Checks agent query cli behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { spawn } = require("node:child_process");
const { createHash } = require("node:crypto");
const { Writable } = require("node:stream");
const { run } = require("../../apps/cli/src/main.cjs");
const runtime = require("../../apps/cli/src/runtime-context.cjs");
const { SettingsRepository } = require("../../packages/storage/src/settings-repository.cjs");
const types = { ...require("../../packages/platform-macos/src/read-only-files.cjs"),
  ...require("../../packages/storage/src/read-only-project-storage.cjs"),
  ...require("../../packages/storage/src/project-catalog.cjs"),
  ...require("../../packages/storage/src/page-retrieval.cjs"),
  ...require("../../packages/storage/src/keyword-search.cjs") };
const { classifyError } = require("../../apps/cli/src/output.cjs");
const ENTRY = path.resolve(__dirname, "../../apps/cli/src/main.cjs");
const HELPER = path.resolve(__dirname, `../../apps/desktop/build/native/${process.arch}/docnest-safe-filesystem`);
const PROJECT = "11111111-1111-1111-1111-111111111111", OTHER = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const PAGE = "AbCdEf01-2345-6789-abcd-ef0123456789", NORMAL = PAGE.replace(/-/g, "").toLowerCase(), ABSENT = "c".repeat(32);
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

function child(args, options = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [ENTRY, ...args], { shell: false, cwd: os.tmpdir(), ...options, stdio: ["ignore", "pipe", "pipe"] });
    const out = [], err = [];
    proc.stdout.on("data", (chunk) => out.push(chunk)); proc.stderr.on("data", (chunk) => err.push(chunk));
    proc.on("error", reject);
    proc.on("close", (code, signal) => resolve({ code, signal, stdout: Buffer.concat(out), stderr: Buffer.concat(err) }));
  });
}
function memoryStream() {
  const chunks = [];
  const stream = new Writable({ highWaterMark: 16, write(chunk, encoding, done) { chunks.push(Buffer.from(chunk)); setImmediate(done); } });
  return { stream, bytes: () => Buffer.concat(chunks) };
}
async function injected(args, { snapshot, failure, guardFailure, onExecute, runtimeOverride } = {}) {
  const out = memoryStream(), err = memoryStream(); let calls = 0, guards = 0;
  const code = await run(args, { stdout: out.stream, stderr: err.stream,
    runtime: runtimeOverride || { selectProfile: () => ({ selection: "explicit", stateDirectory: "/selected" }),
      resolveRuntime: async () => ({ helperExecutable: HELPER }) },
    loadServices: (command) => ({ types, async execute(context, parsed) {
      calls++; onExecute?.(command, context, parsed);
      if (failure) throw failure;
      return { stateDirectory: "/selected", ...snapshot, async assertCurrent() { guards++; if (guardFailure) throw guardFailure; } };
    } }) });
  return { code, stdout: out.bytes(), stderr: err.bytes(), calls, guards };
}
const page = (content = "# CLI\r\n文😀\rno final LF") => ({ projectId: PROJECT, projectName: "Synthetic", pageId: NORMAL,
  title: "CLI", titleSource: "markdown", path: "/mirror/Child 文.md", relativePath: "Child 文.md", content,
  contentHash: sha(content), byteLength: Buffer.byteLength(content), contentState: "verified", privateField: "PRIVATE" });
const project = { projectId: PROJECT, name: "Synthetic", mirrorPath: "/mirror", lastSuccessfulSyncAt: null,
  lastSuccessfulSyncStatus: "not_recorded", availability: { status: "available", code: null, retryable: false }, privateField: "PRIVATE" };
const searchData = { query: "CLI", projectId: null, limit: 20, returned: 1, matchedPages: 1, matchedPagesRelation: "exact", truncated: false,
  results: [{ ...page(), matchedIn: ["title", "body"], match: { line: 1, snippet: "# CLI", privateField: "PRIVATE" } }], privateField: "PRIVATE" };
const omission = { scope: "page", projectId: PROJECT, pageId: NORMAL, code: "RESOURCE_LIMIT", retryable: false };
const incomplete = { code: "INCOMPLETE_QUERY", retryable: false, omissions: [omission], omissionsTotal: 101, omissionsTruncated: true, privateField: "PRIVATE" };

for (const [args, snapshot] of [[["projects", "--json"], { data: { projects: [project] } }],
  [["page", PAGE, "--json"], { data: { page: page() } }], [["search", "CLI", "--json"], { complete: true, data: searchData }]]) {
  test(`dispatch and exact JSON projection: ${args[0]}`, async () => {
    const result = await injected(args, { snapshot, onExecute(command, context, parsed) {
      assert.equal(command, args[0]); assert.equal(context.stateDirectory, "/selected"); assert.equal(context.helperExecutable, HELPER);
      if (command === "page") assert.equal(parsed.pageId, PAGE);
      if (command === "search") assert.equal(parsed.limit, 20);
    } });
    assert.equal(result.code, 0); assert.equal(result.stderr.length, 0); assert.equal(result.calls, 1); assert.equal(result.guards, 1);
    const value = JSON.parse(result.stdout);
    assert.deepEqual(Object.keys(value), ["schemaVersion", "command", "ok", "complete", "observedAt", "profile", "data", "warnings", "error"]);
    assert.equal(new Date(value.observedAt).toISOString(), value.observedAt); assert.equal(value.ok, true); assert.equal(value.complete, true);
    assert.deepEqual(value.profile, { selection: "explicit", stateDirectory: "/selected" });
    assert.deepEqual(value.warnings, []); assert.equal(value.error, null); assert.equal(value.schemaVersion, 1);
    assert.doesNotMatch(result.stdout.toString(), /PRIVATE|assertCurrent|stateDirectory.*stateDirectory/);
    if (args[0] === "projects") {
      const { privateField, ...expected } = project;
      assert.deepEqual(value.data, { projects: [expected] });
    }
    if (args[0] === "page") {
      const { privateField, ...expected } = page();
      assert.deepEqual(value.data, { page: expected });
    }
    if (args[0] === "search") {
      const { content, privateField, ...expectedHit } = searchData.results[0];
      expectedHit.match = { line: 1, snippet: "# CLI" };
      const { privateField: ignored, ...expected } = searchData;
      assert.deepEqual(value.data, { ...expected, results: [expectedHit] });
    }
  });
}
for (const content of ["", "\uFEFF# BOM\r\n文😀\rno LF", "\r", "line\n", "no final LF", "a".repeat(1024 * 1024)]) {
  test(`raw page byte fidelity and backpressure (${Buffer.byteLength(content)} bytes)`, async () => {
    const result = await injected(["page", PAGE], { snapshot: { data: { page: page(content) } } });
    assert.equal(result.code, 0); assert.deepEqual(result.stdout, Buffer.from(content)); assert.equal(result.stderr.length, 0);
  });
}
test("path mode forwards mode flag/filter and emits exact path plus LF", async () => {
  const result = await injected(["--project=-legacy", "page", PAGE, "--path"], { snapshot: { data: { page: { ...page(), content: null } } },
    onExecute(command, context, args) { assert.equal(args.path, true); assert.equal(args.projectId, "-legacy"); } });
  assert.equal(result.stdout.toString(), page().path + "\n"); assert.equal(result.code, 0);
});

for (const json of [false, true]) for (const hits of [false, true]) test(`incomplete search ${json ? "JSON" : "human"} ${hits ? "hits" : "empty"}`, async () => {
  const data = { ...searchData, results: hits ? searchData.results : [], returned: hits ? 1 : 0, matchedPages: hits ? 1 : 0, matchedPagesRelation: "at_least", truncated: hits };
  const result = await injected(["search", "CLI", ...(json ? ["--json"] : [])], { snapshot: { complete: false, data, error: incomplete } });
  assert.equal(result.code, 5);
  if (json) {
    const value = JSON.parse(result.stdout); assert.equal(result.stderr.length, 0); assert.equal(value.ok, false); assert.equal(value.complete, false);
    assert.equal(value.data.returned, data.returned); assert.equal(value.data.matchedPagesRelation, "at_least");
    assert.deepEqual(value.error.details, { omissions: [omission], omissionsTotal: 101, omissionsTruncated: true });
    assert.doesNotMatch(result.stdout.toString(), /PRIVATE/);
  } else {
    assert.match(result.stdout.toString(), /at least/); assert.match(result.stderr.toString(), /INCOMPLETE_QUERY.*incomplete/);
    assert.match(result.stderr.toString(), /101 \(details capped\)/); if (!hits) assert.match(result.stdout.toString(), /coverage is incomplete/);
  }
});
for (const args of [["projects"], ["projects", "--json"], ["page", PAGE], ["page", PAGE, "--path"],
  ["page", PAGE, "--json"], ["search", "CLI"], ["search", "CLI", "--json"]]) for (const partial of [false, true]) {
  test(`final guard discards prepared output ${args.join(" ")} partial=${partial}`, async () => {
    const snapshot = args[0] === "projects" ? { data: { projects: [project] } } : args[0] === "page" ? { data: { page: page("DO_NOT_PUBLISH") } }
      : { data: searchData, complete: !partial, error: partial ? incomplete : null };
    const result = await injected(args, { snapshot, guardFailure: new types.ReadOnlyStorageError("SNAPSHOT_CHANGED", true) });
    assert.equal(result.code, 5); assert.equal(result.guards, 1);
    if (args.includes("--json")) {
      const value = JSON.parse(result.stdout); assert.equal(value.data, null); assert.equal(value.profile.stateDirectory, null);
      assert.equal(value.error.code, "SNAPSHOT_CHANGED"); assert.equal(value.error.retryable, true); assert.equal(result.stderr.length, 0);
    } else { assert.equal(result.stdout.length, 0); assert.match(result.stderr.toString(), /SNAPSHOT_CHANGED/); }
    assert.doesNotMatch(result.stdout.toString() + result.stderr.toString(), /DO_NOT_PUBLISH|\/mirror/);
  });
}
for (const [error, status] of [[new types.PageRetrievalError("PAGE_NOT_FOUND"), 3], [new types.PageRetrievalError("PAGE_NOT_SYNCED"), 3],
  [new types.PageRetrievalError("AMBIGUOUS_PAGE", false, { candidates: [{ projectId: PROJECT, name: "one", secret: "PRIVATE" }], matchesComplete: false, path: "PRIVATE" }), 4],
  [new types.PageRetrievalError("INCOMPLETE_PAGE_LOOKUP", true, { blockedProjects: [{ projectId: PROJECT, code: "INVALID_MANIFEST", retryable: true, path: "PRIVATE" }] }), 5],
  [new types.KeywordSearchError("SEARCH_RESOURCE_LIMIT"), 5], [new types.ReadOnlyStorageError("RESOURCE_LIMIT"), 5],
  [new types.ProjectCatalogError(), 1], [new types.PageRetrievalError("PAGE_RETRIEVAL_FAILED"), 1], [new types.KeywordSearchError("KEYWORD_SEARCH_FAILED"), 1],
  [Object.assign(new Error("PRIVATE"), { code: "PAGE_NOT_FOUND", stack: "PRIVATE", details: "PRIVATE" }), 1]]) {
  test(`classified ${error.code} exit ${status} and safe error details`, async () => {
    for (const json of [false, true]) {
      const result = await injected(["search", "CLI", ...(json ? ["--json"] : [])], { failure: error });
      assert.equal(result.code, status); assert.doesNotMatch(result.stdout.toString() + result.stderr.toString(), /PRIVATE/);
      if (json) { const value = JSON.parse(result.stdout); assert.equal(value.data, null); assert.equal(value.complete, false); assert.equal(value.profile.stateDirectory, null); assert.equal(result.stderr.length, 0); }
      else assert.equal(result.stdout.length, 0);
    }
  });
}
test("resource failure discards exception partials and gives scope-appropriate hints", async () => {
  const failure = Object.assign(new types.KeywordSearchError("SEARCH_RESOURCE_LIMIT"), { data: searchData, results: searchData.results });
  for (const filter of [[], ["--project=legacy"]]) {
    const value = await injected(["search", "CLI", ...filter], { failure });
    assert.equal(value.stdout.length, 0); assert.match(value.stderr.toString(), filter.length ? /requested project exceeds/ : /Use --project/);
    assert.doesNotMatch(value.stderr.toString(), /--limit/);
  }
});
test("formatting completes before final snapshot validation", async () => {
  let formatted = false;
  const record = page();
  Object.defineProperty(record, "content", { get() { formatted = true; return "FORMAT_BEFORE_GUARD"; } });
  const out = memoryStream(), err = memoryStream();
  const status = await run(["page", PAGE, "--json"], { stdout: out.stream, stderr: err.stream,
    runtime: { selectProfile: () => ({ selection: "explicit", stateDirectory: "/selected" }), resolveRuntime: async () => ({ helperExecutable: HELPER }) },
    loadServices: () => ({ types, execute: async () => ({ stateDirectory: "/selected", data: { page: record },
      async assertCurrent() { assert.equal(formatted, true); throw new types.ReadOnlyStorageError("SNAPSHOT_CHANGED", true); } }) }) });
  assert.equal(status, 5); assert.equal(JSON.parse(out.bytes()).data, null); assert.doesNotMatch(out.bytes().toString(), /FORMAT_BEFORE_GUARD/);
});
test("known error classes reconstruct messages and reject unsupported codes/private details", () => {
  const original = new types.ReadOnlyStorageError("SNAPSHOT_CHANGED", true); original.message = "PRIVATE_MESSAGE";
  original.path = "PRIVATE_PATH"; original.cause = "PRIVATE_CAUSE";
  assert.deepEqual(classifyError(original, types), { code: "SNAPSHOT_CHANGED", message: "Storage changed during inspection. Retry the read.", retryable: true, details: null });
  assert.equal(classifyError(new types.ReadOnlyStorageError("PRIVATE_CODE"), types).code, "CLI_FAILED");
  const pending = new types.PageRetrievalError("PAGE_NOT_SYNCED", false, { projects: [{ projectId: PROJECT, name: "Pending", path: "PRIVATE" }], manifest: "PRIVATE" });
  assert.deepEqual(classifyError(pending, types).details, { projects: [{ projectId: PROJECT, name: "Pending" }] });
});
test("human project states, terminal escaping and JSON fidelity", async () => {
  const projects = ["recorded", "not_recorded", "unavailable", "invalid"].map((status) => ({ ...project,
    name: "Danger\x1b\x85\u2028\u202e\\u001b", lastSuccessfulSyncStatus: status,
    lastSuccessfulSyncAt: status === "recorded" ? "2026-10-30T12:30:00.000Z" : null,
    availability: { status: status === "unavailable" ? "missing_manifest" : "available", code: status === "unavailable" ? "MANIFEST_NOT_FOUND" : null, retryable: false } }));
  const human = await injected(["projects"], { snapshot: { data: { projects } } });
  assert.equal(human.code, 0); assert.equal(human.stderr.length, 0);
  assert.match(human.stdout.toString(), /not recorded \(history unknown\)/); assert.match(human.stdout.toString(), /unavailable \(invalid timestamp\)/);
  assert.match(human.stdout.toString(), /missing_manifest \[MANIFEST_NOT_FOUND\]/); assert.match(human.stdout.toString(), /\\u001b\\u0085\\u2028\\u202e\\\\u001b/);
  assert.doesNotMatch(human.stdout.toString(), /\x1b|\x85|\u202e|never/);
  const json = await injected(["projects", "--json"], { snapshot: { data: { projects } } });
  assert.equal(JSON.parse(json.stdout).data.projects[0].name, projects[0].name);
});
test("complete empty and truncated search output, null coordinates", async () => {
  const empty = await injected(["search", "CLI"], { snapshot: { complete: true, data: { ...searchData, results: [], returned: 0, matchedPages: 0 } } });
  assert.equal(empty.code, 0); assert.match(empty.stdout.toString(), /No matches in the inspected committed scope/);
  const result = await injected(["search", "CLI", "--limit=1"], { snapshot: { complete: true, data: { ...searchData, limit: 1, matchedPages: 3, truncated: true,
    results: [{ ...searchData.results[0], title: "title\x1b", path: "/path\u202e", match: { line: null, snippet: "snippet\x85" } }] } } });
  assert.match(result.stdout.toString(), /title\/metadata match/); assert.match(result.stdout.toString(), /matching pages: 3; coverage: complete; truncated: yes/);
  assert.match(result.stdout.toString(), /snippet\\u0085/); assert.doesNotMatch(result.stdout.toString(), /\x1b|\u202e/);
});
test("usage/help/version avoid query initialization; malformed JSON requests get one envelope", async () => {
  for (const args of [[], ["--help"], ["page", "--help"], ["--version"], ["page", "bad", "--json"], ["search", "x", "--unknown", "--json"], ["sync", "--json"]]) {
    const result = await injected(args, { runtimeOverride: { resolveLayout: () => ({ version: "1.2.3" }),
      selectProfile: () => assert.fail("must not select profile"), resolveRuntime: () => assert.fail("must not inspect helper") } });
    assert.equal(result.calls, 0);
    if (args.includes("--json")) { const value = JSON.parse(result.stdout); assert.equal(result.code, 2); assert.equal(value.data, null); assert.equal(value.profile, null); assert.equal(value.command, args[0] === "sync" ? null : args[0]); assert.equal(result.stderr.length, 0); }
    else { assert.equal(result.code, 0); if (args.includes("--version")) assert.equal(result.stdout.toString(), "1.2.3\n"); }
  }
});
test("output errors are clean EPIPE=141 and non-pipe=1", async () => {
  for (const [code, expected] of [["EPIPE", 141], ["EIO", 1]]) {
    const broken = new Writable({ write(chunk, encoding, done) { done(Object.assign(new Error("PRIVATE"), { code })); } });
    const err = memoryStream(); const status = await run(["--help"], { stdout: broken, stderr: err.stream });
    assert.equal(status, expected); assert.doesNotMatch(err.bytes().toString(), /PRIVATE|Error:| at /);
    await new Promise(setImmediate);
  }
});

async function fixture(t, ids = [PROJECT], content = "\uFEFF# Keyword 文\r\nbody keyword😀\rno LF") {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "docnest-cli-")));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const stateDirectory = path.join(root, "profile 文"), main = path.join(root, "mirrors");
  const repo = new SettingsRepository({ stateDirectory }); await repo.setMainFolder(main);
  const projects = new Map();
  for (const [i, id] of ids.entries()) {
    const folder = `Project ${i}`, mirror = path.join(main, folder), markdownPath = path.join(mirror, "Child 文.md"), manifestPath = path.join(mirror, ".docnest/manifest.json");
    await fs.mkdir(path.dirname(manifestPath), { recursive: true });
    await repo.addProject({ rootPageId: id, rootPageUrl: `https://notion.so/${id}`, displayTitle: `Synthetic ${i}`, relativeMirrorFolder: folder, paused: false });
    await fs.writeFile(markdownPath, content);
    await fs.writeFile(manifestPath, JSON.stringify({ version: 1, pages: [{ projectId: id, pageId: PAGE, targetRelativePath: "Child 文.md", generatedHash: sha(content) }] }));
    projects.set(id, { mirror, markdownPath, manifestPath });
  }
  const query = (...args) => child(["--state-dir", stateDirectory, ...args]);
  return { root, stateDirectory, main, projects, query, repo, content };
}
async function inventory(root, relative = "") {
  const absolute = path.join(root, relative), s = await fs.lstat(absolute, { bigint: true });
  const record = { [relative]: { mode: String(s.mode), inode: String(s.ino), device: String(s.dev), size: String(s.size),
    links: String(s.nlink), mtime: String(s.mtimeNs), ctime: String(s.ctimeNs), ...(s.isFile() ? { hash: sha(await fs.readFile(absolute)) } : {}) } };
  if (s.isDirectory()) for (const name of (await fs.readdir(absolute)).sort()) Object.assign(record, await inventory(root, path.join(relative, name)));
  return record;
}

test("actual development entry, cwd independence, projects/page/path/search and JSON", async (t) => {
  const f = await fixture(t), before = await inventory(f.root);
  for (const args of [["projects"], ["projects", "--json"], ["page", PAGE], ["page", PAGE, "--path"], ["page", PAGE.toUpperCase(), "--json"],
    ["search", "keyword"], ["search", "keyword", `--project=${PROJECT.replace(/-/g, "")}`, "--limit=1", "--json"], ["search", "absent phrase", "--json"]]) {
    const r = await f.query(...args); assert.equal(r.code, 0, r.stderr.toString()); assert.equal(r.stderr.length, 0);
    if (args.includes("--json")) {
      const value = JSON.parse(r.stdout); assert.equal(value.ok, true); assert.equal(value.profile.stateDirectory, f.stateDirectory);
      if (args[0] === "page") { assert.equal(value.data.page.content, f.content); assert.equal(value.data.page.byteLength, Buffer.byteLength(f.content)); assert.equal(value.data.page.contentHash, sha(f.content)); }
      if (args[0] === "search") { assert.equal(value.data.returned, args[1] === "keyword" ? 1 : 0); assert.equal(value.data.matchedPagesRelation, "exact"); }
    } else if (args[0] === "page") assert.deepEqual(r.stdout, Buffer.from(args.includes("--path") ? f.projects.get(PROJECT).markdownPath + "\n" : f.content));
    else assert.match(r.stdout.toString(), new RegExp(PROJECT));
  }
  assert.deepEqual(await inventory(f.root), before);
});
test("source help and version work without selected profile; source query requires it", async () => {
  for (const args of [[], ["--help"], ["search", "--help"], ["--version"]]) {
    const r = await child(args); assert.equal(r.code, 0); assert.equal(r.stderr.length, 0);
    if (args[0] === "--version") assert.equal(r.stdout.toString().trim(), require("../../apps/desktop/package.json").version);
  }
  const r = await child(["projects", "--json"]), value = JSON.parse(r.stdout);
  assert.equal(r.code, 2); assert.equal(value.error.code, "PROFILE_REQUIRED"); assert.equal(value.profile, null); assert.equal(r.stderr.length, 0);
});
test("identical IDs in two profiles stay isolated; failed selection never falls back", async (t) => {
  const a = await fixture(t, [PROJECT], "# First profile"), b = await fixture(t, [PROJECT], "# Second profile");
  for (const [f, text] of [[a, "# First profile"], [b, "# Second profile"]]) assert.equal((await f.query("page", PAGE)).stdout.toString(), text);
  for (const target of [path.join(a.root, "missing"), a.main]) {
    const r = await child(["--state-dir", target, "page", PAGE, "--json"], { env: { ...process.env, HOME: b.root, NOTION_TOKEN: "PRIVATE_CREDENTIAL" } });
    assert.equal(r.code, 5); assert.equal(JSON.parse(r.stdout).data, null); assert.doesNotMatch(r.stdout.toString() + r.stderr.toString(), /First profile|Second profile|PRIVATE_CREDENTIAL/);
  }
  await fs.writeFile(path.join(a.stateDirectory, "settings.json"), "PRIVATE_CORRUPT");
  const r = await a.query("projects", "--json"); assert.equal(r.code, 5); assert.equal(JSON.parse(r.stdout).error.code, "INVALID_SETTINGS");
  const alias = path.join(a.root, "profile-alias"); await fs.symlink(b.stateDirectory, alias);
  const unsafe = await child(["--state-dir", alias, "projects", "--json"]); assert.equal(unsafe.code, 5); assert.equal(JSON.parse(unsafe.stdout).error.code, "UNSAFE_PATH");
});
test("native missing/ambiguous/incomplete page lookups and scoped isolation", async (t) => {
  const f = await fixture(t, [PROJECT, OTHER]);
  let r = await f.query("page", PAGE, "--json"), value = JSON.parse(r.stdout);
  assert.equal(r.code, 4); assert.equal(value.error.code, "AMBIGUOUS_PAGE"); assert.equal(value.error.details.candidates.length, 2); assert.equal(value.error.details.matchesComplete, true);
  assert.equal((await f.query("page", PAGE, `--project=${PROJECT}`, "--path")).code, 0);
  r = await f.query("page", ABSENT, "--json"); assert.equal(r.code, 3); assert.equal(JSON.parse(r.stdout).error.code, "PAGE_NOT_FOUND");
  const manifest = JSON.parse(await fs.readFile(f.projects.get(PROJECT).manifestPath));
  manifest.projects = [{ projectId: PROJECT, rootPageId: PROJECT, authoritativeHierarchy: [{ pageId: PROJECT, parentPageId: null, title: "Root" }, { pageId: ABSENT, parentPageId: PROJECT, title: "Pending" }], content: [] }];
  await fs.writeFile(f.projects.get(PROJECT).manifestPath, JSON.stringify(manifest));
  r = await f.query("page", ABSENT, `--project=${PROJECT}`, "--json"); assert.equal(r.code, 3); assert.equal(JSON.parse(r.stdout).error.code, "PAGE_NOT_SYNCED");
  await fs.writeFile(f.projects.get(OTHER).manifestPath, "PRIVATE_INVALID_MANIFEST");
  r = await f.query("page", PAGE, "--json"); assert.equal(r.code, 5); assert.equal(JSON.parse(r.stdout).error.code, "INCOMPLETE_PAGE_LOOKUP");
  assert.equal((await f.query("page", PAGE, `--project=${PROJECT}`)).code, 0);
  assert.equal((await f.query("search", "keyword", `--project=${PROJECT}`)).code, 0);
  r = await f.query("page", PAGE, "--project=unknown", "--json"); assert.equal(r.code, 3); assert.equal(JSON.parse(r.stdout).error.code, "PROJECT_NOT_FOUND");
});
test("native incomplete searches, unavailable catalog rows, missing settings and valid empty registry", async (t) => {
  const f = await fixture(t, [PROJECT, OTHER]); await fs.unlink(f.projects.get(OTHER).markdownPath);
  for (const query of ["keyword", "no match"]) for (const json of [false, true]) {
    const r = await f.query("search", query, ...(json ? ["--json"] : [])); assert.equal(r.code, 5);
    if (json) {
      const v = JSON.parse(r.stdout); assert.equal(v.complete, false); assert.equal(v.ok, false); assert.equal(v.data.matchedPagesRelation, "at_least");
      assert.equal(v.data.returned, query === "keyword" ? 1 : 0); assert.equal(v.error.details.omissionsTotal, 1); assert.equal(r.stderr.length, 0);
    } else { assert.match(r.stderr.toString(), /INCOMPLETE_QUERY/); if (query === "no match") assert.match(r.stdout.toString(), /coverage is incomplete/); }
  }
  await fs.unlink(f.projects.get(OTHER).manifestPath);
  const catalog = await f.query("projects", "--json"); assert.equal(catalog.code, 0);
  assert.equal(JSON.parse(catalog.stdout).data.projects.find((p) => p.projectId === OTHER).availability.status, "missing_manifest");
  const emptySettings = JSON.parse(await fs.readFile(path.join(f.stateDirectory, "settings.json")));
  await fs.unlink(path.join(f.stateDirectory, "settings.json"));
  const absent = await f.query("projects", "--json"); assert.equal(absent.code, 5); assert.equal(JSON.parse(absent.stdout).error.code, "SETTINGS_NOT_FOUND");
  await fs.writeFile(path.join(f.stateDirectory, "settings.json"), JSON.stringify({ ...emptySettings, mainFolder: null, projects: [] }));
  const empty = await f.query("projects"); assert.equal(empty.code, 0, empty.stderr.toString()); assert.equal(empty.stdout.toString(), "No registered projects in the selected profile.\n");
});
test("native content/hash and UTF-8 safety remains mandatory in path mode", async (t) => {
  const f = await fixture(t), p = f.projects.get(PROJECT);
  await fs.writeFile(p.markdownPath, "local edit");
  for (const args of [["page", PAGE], ["page", PAGE, "--path"], ["page", PAGE, "--json"]]) {
    const r = await f.query(...args); assert.equal(r.code, 5);
    if (args.includes("--json")) assert.equal(JSON.parse(r.stdout).error.code, "CONTENT_MISMATCH"); else assert.equal(r.stdout.length, 0);
  }
  const bytes = Buffer.from([0xff, 0xfe]); await fs.writeFile(p.markdownPath, bytes);
  const manifest = JSON.parse(await fs.readFile(p.manifestPath)); manifest.pages[0].generatedHash = sha(bytes); await fs.writeFile(p.manifestPath, JSON.stringify(manifest));
  const r = await f.query("page", PAGE, "--path"); assert.equal(r.code, 5); assert.equal(r.stdout.length, 0); assert.match(r.stderr.toString(), /INVALID_MARKDOWN/);
});
test("native page-local oversize omission differs from fatal resource failure", async (t) => {
  const f = await fixture(t), p = f.projects.get(PROJECT);
  const descriptor = await fs.open(p.markdownPath, "r+"); await descriptor.truncate(16 * 1024 * 1024 + 1); await descriptor.close();
  const before = await inventory(f.root);
  const r = await f.query("search", "keyword", `--project=${PROJECT}`, "--json"), value = JSON.parse(r.stdout);
  assert.equal(r.code, 5); assert.equal(r.stderr.length, 0); assert.equal(value.error.code, "INCOMPLETE_QUERY");
  assert.equal(value.data.returned, 0); assert.equal(value.data.matchedPagesRelation, "at_least");
  assert.equal(value.error.details.omissions[0].code, "RESOURCE_LIMIT");
  assert.deepEqual(await inventory(f.root), before);
});
test("native valid empty page emits zero bytes and JSON preserves empty content", async (t) => {
  const f = await fixture(t, [PROJECT], "");
  const raw = await f.query("page", PAGE), json = await f.query("page", PAGE, "--json");
  assert.equal(raw.code, 0); assert.equal(raw.stdout.length, 0); assert.equal(raw.stderr.length, 0);
  assert.equal(json.code, 0); const value = JSON.parse(json.stdout);
  assert.equal(value.data.page.content, ""); assert.equal(value.data.page.byteLength, 0); assert.equal(value.data.page.contentHash, sha(""));
});

test("fixed runtime layouts/version, matching helper architecture and safe failure", async (t) => {
  assert.equal(runtime.resolveLayout().kind, "source"); assert.equal((await runtime.resolveRuntime()).helperExecutable, HELPER);
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "docnest-cli-layout-"))); t.after(() => fs.rm(root, { recursive: true, force: true }));
  const source = path.join(root, "apps/cli/src"), desktop = path.join(root, "apps/desktop");
  await fs.mkdir(source, { recursive: true }); await fs.mkdir(desktop); await fs.writeFile(path.join(desktop, "package.json"), JSON.stringify({ name: "@docnest/desktop", version: "1.2.3" }));
  assert.throws(() => runtime.resolveLayout({ moduleDirectory: source }), { code: "CLI_FAILED" });
  const marker = path.join(root, "packages/platform-macos/src/read-only-files.cjs");
  await fs.mkdir(path.dirname(marker), { recursive: true }); await fs.writeFile(marker, "// Synthetic source-layout marker.\n");
  assert.equal(runtime.resolveLayout({ moduleDirectory: source }).version, "1.2.3");
  await assert.rejects(runtime.resolveRuntime({ moduleDirectory: source }), { code: "INSPECTION_UNAVAILABLE" });
  const helper = path.join(desktop, "build/native", process.arch, "docnest-safe-filesystem"); await fs.mkdir(path.dirname(helper), { recursive: true });
  await fs.symlink(HELPER, helper); await assert.rejects(runtime.resolveRuntime({ moduleDirectory: source }), { code: "INSPECTION_UNAVAILABLE" }); await fs.unlink(helper);
  await fs.copyFile(HELPER, helper); await fs.chmod(helper, 0o644); await assert.rejects(runtime.resolveRuntime({ moduleDirectory: source }), { code: "INSPECTION_UNAVAILABLE" });
  await fs.chmod(helper, 0o755); assert.equal((await runtime.resolveRuntime({ moduleDirectory: source })).helperExecutable, helper);
  const wrong = Buffer.alloc(8); wrong.writeUInt32LE(0xfeedfacf); wrong.writeUInt32LE(process.arch === "arm64" ? 0x01000007 : 0x0100000c, 4); await fs.writeFile(helper, wrong);
  await assert.rejects(runtime.resolveRuntime({ moduleDirectory: source }), { code: "INSPECTION_UNAVAILABLE" });
  await assert.rejects(runtime.resolveRuntime({ platform: "linux" }), { code: "INSPECTION_UNAVAILABLE" });
  await assert.rejects(runtime.resolveRuntime({ arch: "unsupported" }), { code: "INSPECTION_UNAVAILABLE" });
  assert.throws(() => runtime.resolveLayout({ moduleDirectory: root }), { code: "CLI_FAILED" });
  const contents = path.join(root, "Renamed.app/Contents"), bundle = path.join(contents, "Resources/app/apps/cli/src"), executable = path.join(contents, "MacOS/SettDoc");
  await fs.mkdir(bundle, { recursive: true }); await fs.mkdir(path.dirname(executable)); await fs.writeFile(executable, "synthetic runtime");
  await fs.writeFile(path.join(contents, "Resources/app/package.json"), JSON.stringify({ name: "docnest", version: "4.5.6" }));
  assert.equal(runtime.resolveLayout({ moduleDirectory: bundle, executable, electronVersion: "39.8.10" }).version, "4.5.6");
  assert.throws(() => runtime.resolveLayout({ moduleDirectory: bundle, executable: process.execPath, electronVersion: "39" }), { code: "CLI_FAILED" });
  assert.throws(() => runtime.resolveLayout({ moduleDirectory: bundle, executable, electronVersion: null }), { code: "CLI_FAILED" });
  assert.throws(() => runtime.selectProfile({}), { code: "PROFILE_REQUIRED" });
});

test("actual CLI handles early consumer close without stack (141)", async () => {
  const proc = spawn(process.execPath, [ENTRY, "--help"], { stdio: ["ignore", "pipe", "pipe"], shell: false });
  let stderr = ""; proc.stderr.on("data", (b) => { stderr += b; }); proc.stdout.destroy();
  const code = await new Promise((resolve) => proc.on("close", resolve)); assert.equal(code, 141); assert.equal(stderr, "");
});
test("SIGINT/SIGTERM before publication emit no query-result bytes", async (t) => {
  const f = await fixture(t);
  const preload = path.join(f.root, "hold-final-guard.cjs");
  await fs.writeFile(preload, `const Module = require('node:module'), load = Module._load;
Module._load = function(name, ...rest) {
  const service = load.call(this, name, ...rest);
  if (!name.endsWith('/keyword-search.cjs')) return service;
  return { ...service, createKeywordSearch(options) {
    const delegate = service.createKeywordSearch(options);
    return { async search(args) {
      const snapshot = await delegate.search(args);
      return { ...snapshot, async assertCurrent() {
        process.stderr.write('ready\\n');
        await new Promise(resolve => setTimeout(resolve, 30000));
        return snapshot.assertCurrent();
      } };
    } };
  } };
};\n`);
  for (const signal of ["SIGINT", "SIGTERM"]) {
    const proc = spawn(process.execPath, ["--require", preload, ENTRY, "--state-dir", f.stateDirectory, "search", "keyword", "--json"], { stdio: ["ignore", "pipe", "pipe"], shell: false });
    const output = []; proc.stdout.on("data", (b) => output.push(b));
    const closed = new Promise((resolve) => proc.on("close", (code, observedSignal) => resolve({ code, signal: observedSignal })));
    await new Promise((resolve) => proc.stderr.once("data", resolve)); proc.kill(signal);
    assert.deepEqual(await closed, { code: null, signal }); assert.equal(Buffer.concat(output).length, 0);
  }
});

test("offline read-only CLI children preserve complete synthetic inventories", async (t) => {
  const f = await fixture(t), p = f.projects.get(PROJECT);
  for (const [name, bytes] of [[".docnest/lock", "LOCK_SENTINEL"], [".docnest/recovery.json", "RECOVERY_SENTINEL"], ["asset.bin", "ASSET_SENTINEL"], ["Unmanaged.md", "unmanaged-only-phrase"]]) await fs.writeFile(path.join(p.mirror, name), bytes);
  const preload = path.join(f.root, "read-only-guard.cjs");
  await fs.writeFile(preload, `"use strict";
const fs = require('node:fs'), fsp = require('node:fs/promises'), cp = require('node:child_process'), Module = require('node:module');
let violations = 0;
const deny = () => { violations++; throw new Error('Forbidden query operation'); };
for (const name of ['writeFile','appendFile','mkdir','mkdtemp','rename','unlink','rm','rmdir','chmod','chown','truncate','copyFile','cp','link','symlink','utimes','lutimes','write','writev','ftruncate','fchmod','fchown','futimes','createWriteStream']) {
  if (fs[name]) fs[name] = deny; if (fs[name + 'Sync']) fs[name + 'Sync'] = deny; if (fsp[name]) fsp[name] = deny;
}
const check = (flags) => { if (typeof flags !== 'number' || (flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_APPEND))) deny(); };
const open = fsp.open.bind(fsp); fsp.open = async (file, flags, ...rest) => {
  check(flags); const handle = await open(file, flags, ...rest);
  return new Proxy(handle, {get(target, name) { if (['write','writev','writeFile','appendFile','truncate','chmod','chown','utimes'].includes(name)) return deny;
    const value = Reflect.get(target, name, target); return typeof value === 'function' ? value.bind(target) : value; }});
};
const openSync = fs.openSync.bind(fs); fs.openSync = (file, flags, ...rest) => { if (flags !== 'r') check(flags); return openSync(file, flags, ...rest); };
const execFile = cp.execFile.bind(cp); cp.execFile = (file, args, options, callback) => {
  if (file !== ${JSON.stringify(HELPER)} || args[0] !== 'inspect' || options.shell !== false) return deny();
  return execFile(file, args, options, callback);
};
for (const name of ['exec','execSync','execFileSync','spawn','spawnSync','fork']) cp[name] = deny;
const load = Module._load; Module._load = function(name, ...rest) {
  if (/^(?:node:)?(?:net|tls|http|https|http2|dgram|dns)$/.test(name) || /electron|credentials|keychain|notion-reader|sync-runtime|sync-coordinator|sync-project-storage|launch-profile|packaging/.test(name)) return deny();
  return load.call(this, name, ...rest);
};
global.fetch = deny;
process.on('exit', () => { if (violations) process.exitCode = 91; });
`);
  const before = await inventory(f.root), env = { ...process.env, NODE_OPTIONS: `--require=${preload}`, HOME: f.root, NOTION_TOKEN: "PRIVATE_TEST_CREDENTIAL" };
  for (const args of [["projects", "--json"], ["page", PAGE], ["page", PAGE, "--path"], ["search", "keyword", "--json"], ["search", "unmanaged-only-phrase", "--json"], ["page", ABSENT, "--json"]]) {
    const r = await child(["--state-dir", f.stateDirectory, ...args], { env });
    assert.equal(r.code, args[0] === "page" && args[1] === ABSENT ? 3 : 0, r.stderr.toString());
    assert.equal(r.stderr.length, 0); assert.doesNotMatch(r.stdout.toString(), /PRIVATE_TEST_CREDENTIAL|LOCK_SENTINEL|RECOVERY_SENTINEL|ASSET_SENTINEL/);
    if (args[1] === "unmanaged-only-phrase") assert.equal(JSON.parse(r.stdout).data.returned, 0);
  }
  assert.deepEqual(await inventory(f.root), before);
});
