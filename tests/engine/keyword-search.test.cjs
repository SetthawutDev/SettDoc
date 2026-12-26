/*
 * Purpose: Checks keyword search behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { createHash } = require("node:crypto");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { createKeywordSearch, KeywordSearchError } = require("../../packages/storage/src/keyword-search.cjs");
const { createReadOnlyProjectStorage, ReadOnlyProjectStorageError: ProjectError, MARKDOWN_LIMIT } = require("../../packages/storage/src/read-only-project-storage.cjs");
const { ReadOnlyStorageError: StorageError } = require("../../packages/platform-macos/src/read-only-files.cjs");
const { SettingsRepository } = require("../../packages/storage/src/settings-repository.cjs");
const { nativeFilesystem } = require("../helpers/native-storage.cjs");

const PROJECT = "11111111-1111-1111-1111-111111111111", OTHER = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const PAGE = "AbCdEf01-2345-6789-abcd-ef0123456789", NORMAL = PAGE.replace(/-/g, "").toLowerCase();
const sha = (text) => createHash("sha256").update(text).digest("hex");
const service = (storage, now) => createKeywordSearch({ storage, now });
const find = (storage, query = "needle", options = {}) => service(storage).search({ query, ...options });

// Trusted-dependency fixtures isolate orchestration/budgets from native IO.
function mock(groups = [{ id: PROJECT, pages: [{ id: PAGE, text: "# Needle\nbody" }] }], hooks = {}) {
  const stats = { reads: [], manifests: [], settings: 0, guards: 0 };
  const settings = { schemaVersion: 1, mainFolder: "/mirror", globallyPaused: false,
    projects: groups.map((g) => ({ rootPageId: g.id, displayTitle: g.name || g.id, relativeMirrorFolder: g.id, paused: false })) };
  const storage = {
    async readSettings() {
      stats.settings++;
      return { stateDirectory: "/profile", settings, assertCurrent: async () => { stats.guards++; await hooks.guard?.("settings"); } };
    },
    async readManifest(id) {
      stats.manifests.push(id);
      const group = groups.find((g) => g.id.replace(/-/g, "").toLowerCase() === String(id).replace(/-/g, "").toLowerCase());
      if (!group) throw new ProjectError("PROJECT_NOT_FOUND");
      await hooks.manifest?.(group, stats);
      if (group.error) throw group.error;
      const snapshot = { stateDirectory: "/profile", settings, project: settings.projects.find((p) => p.rootPageId === group.id),
        mirrorRoot: `/mirror/${group.id}`, manifest: { version: 1, projectState: group.state || null,
          pages: group.pages.map((p) => ({ projectId: group.id, pageId: p.id, targetRelativePath: `${p.id}.md`,
            generatedHash: "0".repeat(64), availability: "available", path: `/mirror/${group.id}/${p.id}.md`,
            fileIdentity: { size: String(p.size ?? Buffer.byteLength(p.text || "")) } })) },
        async assertCurrent() { stats.guards++; await hooks.guard?.(group.id); },
        async scanManagedMarkdown({ beforeRead, onRead, onError }) {
          try {
            await snapshot.assertCurrent();
            const entries = [...snapshot.manifest.pages].sort((a, b) => Buffer.compare(Buffer.from(a.pageId), Buffer.from(b.pageId)));
            for (const entry of entries) {
              if (await beforeRead(entry) === false) continue;
              let read;
              try { read = await snapshot.readManagedMarkdown(entry.pageId); }
              catch (error) { await onError(entry, error); continue; }
              await onRead(entry, read);
            }
          } finally { await snapshot.assertCurrent(); }
        },
        async readManagedMarkdown(pageId) {
          stats.reads.push([group.id, pageId]);
          const p = group.pages.find((p) => p.id === pageId), entry = snapshot.manifest.pages.find((p) => p.pageId === pageId);
          await hooks.read?.(group, p, stats);
          if (p.error) throw p.error;
          return { pageId, path: entry.path, relativePath: entry.targetRelativePath, content: p.text || "",
            contentHash: entry.generatedHash, byteLength: Buffer.byteLength(p.text || ""), ...p.result };
        } };
      return hooks.snapshot ? hooks.snapshot(snapshot, stats) : snapshot;
    } };
  return { storage, stats, groups };
}

test("validates factory dependencies with constant errors", () => {
  for (const options of [undefined, {}, { storage: {} }]) assert.throws(() => createKeywordSearch(options), TypeError);
  assert.throws(() => createKeywordSearch({ storage: mock().storage, now: 1 }), TypeError);
  assert.equal(new KeywordSearchError("private").code, "KEYWORD_SEARCH_FAILED");
});
for (const query of [undefined, null, 7, {}, "", "  ", "a\n", "a\r", "a\t", "\0", "\x1b", "\x7f", "\x85", "\u2028", "\u2029", "\ud800", "\udfff", "😀".repeat(513), " ".repeat(513)]) {
  test(`invalid query ${JSON.stringify(query)?.slice(0, 50)} fails before IO`, async () => {
    const f = mock(); await assert.rejects(service(f.storage).search({ query }), { code: "INVALID_QUERY", retryable: false });
    assert.equal(f.stats.settings, 0); assert.deepEqual(f.stats.manifests, []);
  });
}
for (const limit of [0, -1, 101, 1.5, NaN, Infinity, "2", null]) test(`invalid limit ${limit} fails before IO`, async () => {
  const f = mock(); await assert.rejects(find(f.storage, "a", { limit }), { code: "INVALID_LIMIT" });
  assert.equal(f.stats.settings, 0); assert.deepEqual(f.stats.manifests, []);
});
for (const phrase of ["a+b", "[x]", ".*", "a\\b", "(x)?", "$^{}|", "auth  token", "😀".repeat(512)]) {
  test(`literal phrase ${phrase.slice(0, 40)}`, async () => {
    const f = mock([{ id: PROJECT, pages: [{ id: "page", text: `# Other\nBefore ${phrase} after\n${phrase}` }] }]);
    const result = await find(f.storage, phrase);
    assert.equal(result.data.matchedPages, 1); assert.deepEqual(result.data.results[0].matchedIn, ["body"]);
    assert.equal(result.data.results[0].match.line, 2);
  });
}
test("trims outer whitespace, preserves internal spaces, pins Unicode simple folding", async () => {
  for (const [query, text, count] of [[" Needle ", "NEEDLE", 1], ["σ", "ςΣ", 1], ["k", "K", 1],
    ["ss", "ß", 0], ["é", "e\u0301", 0], ["auth token", "auth  token", 0]]) {
    const result = await find(mock([{ id: PROJECT, pages: [{ id: "page", text: `# Other\n${text}` }] }]).storage, query);
    assert.equal(result.data.matchedPages, count); assert.equal(result.data.query, query.trim());
  }
});
test("ranking scans beyond limit, counts all matches, sorts by ordinal project/page IDs", async () => {
  const groups = [{ id: OTHER, pages: [{ id: "z", text: "# NEEDLE" }, { id: "a", text: "# A needle" }] },
    { id: PROJECT, pages: [{ id: "z", text: "# other\nneedle" }, { id: "c", text: "# Needle" },
      { id: "b", text: "# Needle" }, { id: "a", text: "# some needle" }, { id: "no", text: "# nothing" }] }];
  const f = mock(groups), one = await find(f.storage, "needle", { limit: 1 });
  assert.equal(one.data.results[0].pageId, "b"); assert.equal(one.data.matchedPages, 6);
  assert.equal(one.data.truncated, true); assert.equal(f.stats.reads.length, 7);
  const all = await find(f.storage);
  assert.deepEqual(all.data.results.map((p) => [p.projectId, p.pageId]), [[PROJECT, "b"], [PROJECT, "c"], [OTHER, "z"], [PROJECT, "a"], [OTHER, "a"], [PROJECT, "z"]]);
  assert.equal(all.data.limit, 20); assert.equal(all.data.truncated, false);
  assert.deepEqual((await find(mock(groups.map((g) => ({ ...g, pages: [...g.pages].reverse() })).reverse()).storage)).data, all.data);
});
test("duplicate page IDs are separate project contexts and UUID filters avoid unrelated scope", async () => {
  const f = mock([{ id: OTHER, pages: [{ id: PAGE, text: "# needle\nB" }] }, { id: PROJECT, pages: [{ id: PAGE, text: "# needle\nA" }] }]);
  assert.deepEqual((await find(f.storage)).data.results.map((p) => p.pageId), [NORMAL, NORMAL]);
  f.stats.manifests.length = 0; f.stats.settings = 0;
  const result = await find(f.storage, "needle", { projectId: PROJECT.replace(/-/g, "") });
  assert.equal(result.data.projectId, PROJECT); assert.equal(result.data.returned, 1);
  assert.equal(f.stats.settings, 0); assert.deepEqual(f.stats.manifests, [PROJECT.replace(/-/g, "")]);
  await assert.rejects(find(f.storage, "needle", { projectId: "absent" }), { code: "PROJECT_NOT_FOUND" });
});
test("legacy Unicode IDs use scalar/UTF-8 ordinal order and title exactness checks the full span", async () => {
  const f = mock([{ id: PROJECT, state: { authoritativeHierarchy: [{ pageId: "a", title: "needle\n" }] },
    pages: [{ id: "😀", text: "# needle" }, { id: "\ue000", text: "# needle" }, { id: "Z", text: "# needle" },
      { id: "a", text: "body" }] }]);
  assert.deepEqual((await find(f.storage)).data.results.map((p) => p.pageId), ["Z", "\ue000", "😀", "a"]);
});
test("complete empty scopes and exactly limited results are explicit successes", async () => {
  for (const groups of [[], [{ id: PROJECT, pages: [] }], [{ id: PROJECT, pages: [{ id: "page", text: "no match" }] }]]) {
    const result = await find(mock(groups).storage);
    assert.equal(result.complete, true); assert.equal(result.error, null); assert.deepEqual(result.data.results, []);
    assert.equal(result.data.matchedPagesRelation, "exact"); assert.equal(result.data.truncated, false);
  }
  assert.equal((await find(mock().storage, "needle", { limit: 1 })).data.truncated, false);
});
test("projection is narrow and recursively frozen; retained strings preserve source", async () => {
  const result = await find(mock().storage);
  const page = result.data.results[0];
  assert.deepEqual(page.matchedIn, ["title", "body"]); assert.equal(page.match.snippet, "# Needle");
  assert.equal(page.pageId, NORMAL); assert.equal(page.contentState, "verified");
  assert.doesNotMatch(JSON.stringify(result), /settings|fileIdentity|manifest|rootPageUrl|"content":/);
  function frozen(value) { if (value && typeof value === "object") { assert.ok(Object.isFrozen(value)); Object.values(value).forEach(frozen); } }
  frozen(result); await result.assertCurrent();
});
for (const ending of ["\n", "\r\n", "\r"]) test(`line numbers preserve ${JSON.stringify(ending)}`, async () => {
  const text = `\uFEFF# Other${ending}empty${ending}  needle [x]  ${ending}needle`;
  const result = await find(mock([{ id: PROJECT, pages: [{ id: "p", text }] }]).storage);
  assert.deepEqual(result.data.results[0].match, { line: 3, snippet: "  needle [x]  " });
});
for (const position of [0, 120, 300, 600]) test(`bounded surrogate-safe snippet at ${position}`, async () => {
  const text = `${"😀".repeat(position)}needle${"😀".repeat(600 - position)}`;
  const result = await find(mock([{ id: PROJECT, pages: [{ id: "p", text: `# Other\n${text}` }] }]).storage);
  const snippet = result.data.results[0].match.snippet;
  assert.ok([...snippet].length <= 240); assert.match(snippet, /needle/); assert.doesNotMatch(snippet, /\p{Cs}/u);
  if (position > 120) assert.ok(snippet.startsWith("…"));
  if (position < 300) assert.ok(snippet.endsWith("…"));
});
test("long literal shows beginning without exceeding snippet cap; short lines are exact", async () => {
  const query = "😀".repeat(300), text = `${query} end`;
  const page = (await find(mock([{ id: PROJECT, pages: [{ id: "p", text }] }]).storage, query)).data.results[0];
  assert.equal([...page.match.snippet].length, 239); assert.equal(page.match.snippet, "😀".repeat(238) + "…");
  const line = "x".repeat(234) + "needle";
  assert.equal((await find(mock([{ id: PROJECT, pages: [{ id: "p", text: line }] }]).storage)).data.results[0].match.snippet, line);
});
test("escaped generated H1 and all title fallbacks match CLI-01C", async () => {
  const f = mock([{ id: PROJECT, name: "Project needle", state: { authoritativeHierarchy: [{ pageId: "hierarchy", title: "Hierarchy needle" }] },
    pages: [{ id: "heading", text: "\uFEFF# \\[Needle\\]\r\nbody" }, { id: "hierarchy", text: "body" },
      { id: PROJECT, text: "body" }, { id: "Filename needle", text: "body" }] }]);
  const pages = (await find(f.storage)).data.results;
  assert.deepEqual(pages.map((p) => p.titleSource).sort(), ["filename", "hierarchy", "markdown", "project"]);
  for (const p of pages) {
    assert.equal(p.match.line, p.titleSource === "markdown" ? 1 : null);
    if (p.titleSource === "markdown") { assert.equal(p.title, "[Needle]"); assert.deepEqual(p.matchedIn, ["title", "body"]); }
    else assert.deepEqual(p.matchedIn, ["title"]);
  }
  const escaped = mock([{ id: PROJECT, pages: [{ id: "p", text: "# \\[Needle\\]" }] }]);
  const titleOnly = (await find(escaped.storage, "[needle]")).data.results[0];
  assert.deepEqual(titleOnly.matchedIn, ["title"]); assert.equal(titleOnly.match.line, 1); assert.equal(titleOnly.match.snippet, "[Needle]");
});
for (const code of ["MANAGED_FILE_MISSING", "CONTENT_MISMATCH", "INVALID_MARKDOWN", "RESOURCE_LIMIT", "READ_FAILED", "UNSAFE_PATH"]) {
  test(`stable page ${code} creates qualified partial coverage`, async () => {
    const error = ["MANAGED_FILE_MISSING", "CONTENT_MISMATCH", "INVALID_MARKDOWN"].includes(code) ? new ProjectError(code, true) : new StorageError(code, true);
    const result = await find(mock([{ id: PROJECT, pages: [{ id: "bad", text: "# Needle", error }, { id: "good", text: "# Needle" }] }]).storage);
    assert.equal(result.complete, false); assert.equal(result.data.matchedPagesRelation, "at_least");
    assert.equal(result.data.matchedPages, 1); assert.equal(result.data.truncated, false);
    assert.deepEqual(result.error, { code: "INCOMPLETE_QUERY", retryable: true, omissions: [{ scope: "page", projectId: PROJECT, pageId: "bad", code, retryable: true }], omissionsTotal: 1, omissionsTruncated: false });
  });
}
test("bounded omission diagnostics sort globally and retryability includes omitted records", async () => {
  const pages = Array.from({ length: 110 }, (_, i) => ({ id: `p${String(i).padStart(3, "0")}`, size: MARKDOWN_LIMIT + 1, text: "" }));
  const result = await find(mock([{ id: OTHER, error: new ProjectError("MANIFEST_NOT_FOUND", true), pages: [] }, { id: PROJECT, pages }]).storage);
  assert.equal(result.complete, false); assert.deepEqual(result.data.results, []);
  assert.equal(result.error.omissionsTotal, 111); assert.equal(result.error.omissions.length, 100);
  assert.equal(result.error.omissionsTruncated, true); assert.equal(result.error.retryable, false);
  assert.equal(result.error.omissions[0].pageId, "p000"); assert.equal(result.error.omissions[99].pageId, "p099");
  const groups = Array.from({ length: 101 }, (_, i) => ({ id: `project${String(i).padStart(3, "0")}`, pages: [],
    error: new ProjectError(i === 100 ? "INVALID_MANIFEST" : "MANIFEST_NOT_FOUND", i !== 100) }));
  const projects = await find(mock(groups).storage);
  assert.ok(projects.error.omissions.every((item) => item.retryable));
  assert.equal(projects.error.retryable, false); assert.equal(projects.error.omissionsTotal, 101);
});
test("failed catalog rows are probed fresh and may recover; unavailable scopes remain incomplete", async () => {
  const f = mock(undefined, { manifest(group, stats) { if (stats.manifests.length === 1) throw new ProjectError("MANIFEST_NOT_FOUND", true); } });
  assert.equal((await find(f.storage)).complete, true);
  for (const code of ["MANIFEST_NOT_FOUND", "INVALID_MANIFEST", "UNSAFE_PATH", "ROOT_UNAVAILABLE"]) {
    const error = code.includes("MANIFEST") ? new ProjectError(code) : new StorageError(code);
    const broken = mock([{ id: PROJECT, pages: [] }, { id: OTHER, pages: [], error }]);
    const result = await find(broken.storage);
    assert.equal(result.complete, false); assert.equal(result.error.omissions[0].scope, "project");
    await assert.rejects(find(broken.storage, "needle", { projectId: OTHER }), { code });
  }
});
test("later readable omissions do not refresh a returned partial observation into completeness", async () => {
  const group = { id: PROJECT, pages: [], error: new ProjectError("MANIFEST_NOT_FOUND", true) };
  const result = await find(mock([group]).storage);
  delete group.error;
  await result.assertCurrent(); assert.equal(result.complete, false); assert.equal(result.error.omissionsTotal, 1);
});
for (const code of ["STORAGE_NOT_CONFIGURED", "MIGRATION_PENDING", "INVALID_MIGRATION", "INVALID_SETTINGS", "SETTINGS_NOT_FOUND"]) {
  test(`profile barrier ${code} remains fatal`, async () => {
    await assert.rejects(find(mock([{ id: PROJECT, pages: [], error: new ProjectError(code) }]).storage), { code });
  });
}
test("unknown errors, spoofed codes and malformed reads never become omissions or leak secrets", async () => {
  for (const error of [Object.assign(new Error("PRIVATE_SECRET"), { code: "CONTENT_MISMATCH" }), new ProjectError("PAGE_NOT_FOUND"), new Error("PRIVATE_SECRET")]) {
    const f = mock([{ id: PROJECT, pages: [{ id: "p", text: "# Needle", error }] }]);
    await assert.rejects(find(f.storage), (safe) => {
      assert.equal(safe.code, "KEYWORD_SEARCH_FAILED"); assert.doesNotMatch(safe.message + JSON.stringify(safe), /PRIVATE_SECRET/);
      assert.equal(safe.cause, undefined); return true;
    });
  }
  for (const result of [{ pageId: "wrong" }, { path: "/wrong" }, { relativePath: "wrong" }, { byteLength: 1 }, { contentHash: "wrong" }, { content: null }]) {
    await assert.rejects(find(mock([{ id: PROJECT, pages: [{ id: "p", text: "# Needle", result }] }]).storage), { code: "KEYWORD_SEARCH_FAILED" });
  }
});
test("mixed profile/settings/membership dependencies fail safely", async () => {
  for (const kind of ["profile", "settings", "membership", "read", "duplicate"]) {
    const f = mock([{ id: PROJECT, pages: [] }, { id: OTHER, pages: [] }], { snapshot(s, stats) {
      if (stats.manifests.length !== 4) return s;
      if (kind === "profile") return { ...s, stateDirectory: "/other" };
      if (kind === "read") return { ...s, readManagedMarkdown: null };
      if (kind === "duplicate") return { ...s, manifest: { ...s.manifest, pages: [{ projectId: OTHER, pageId: "p", targetRelativePath: "p.md", generatedHash: "x" }, { projectId: OTHER, pageId: "p", targetRelativePath: "p.md", generatedHash: "x" }] } };
      return { ...s, settings: { ...s.settings, ...(kind === "settings" ? { globallyPaused: true } : { projects: [] }) } };
    } });
    await assert.rejects(find(f.storage), { code: ["settings", "membership"].includes(kind) ? "SNAPSHOT_CHANGED" : "KEYWORD_SEARCH_FAILED" });
  }
});
test("guard failures override local omissions, budget errors and observed hits", async () => {
  for (const code of ["SNAPSHOT_CHANGED", "READ_FAILED", "INSPECTION_UNAVAILABLE", "UNSAFE_PATH"]) {
    const f = mock(undefined, { guard() { if (f.stats.reads.length) throw Object.assign(new StorageError(code, true), { message: "PRIVATE" }); } });
    await assert.rejects(find(f.storage), (e) => { assert.equal(e.code, code); assert.doesNotMatch(e.message, /PRIVATE/); return true; });
  }
  const f = mock([{ id: PROJECT, pages: [{ id: "p", text: "", error: new ProjectError("CONTENT_MISMATCH") }] }], {
    guard() { if (f.stats.reads.length) throw new StorageError("SNAPSHOT_CHANGED", true); } });
  await assert.rejects(find(f.storage), { code: "SNAPSHOT_CHANGED" });
});
test("anchored disappearing project is a changed scope", async () => {
  const f = mock(undefined, { manifest(group, stats) { if (stats.manifests.length === 2) throw new ProjectError("PROJECT_NOT_FOUND"); } });
  await assert.rejects(find(f.storage), { code: "SNAPSHOT_CHANGED" });
});
test("returned original guard covers nonmatches and does not expire with the work clock", async () => {
  let fail = false, time = 0;
  const f = mock(undefined, { guard() { if (fail) throw new StorageError("SNAPSHOT_CHANGED", true); } });
  const result = await service(f.storage, () => time).search({ query: "absent" });
  time = 999999; await result.assertCurrent(); fail = true;
  await assert.rejects(result.assertCurrent(), { code: "SNAPSHOT_CHANGED" });
});
test("cooperative time budget always executes original final guards", async () => {
  let time = 0;
  const f = mock(undefined, { read() { time = 60000; } });
  await assert.rejects(service(f.storage, () => time).search({ query: "needle" }), { code: "SEARCH_RESOURCE_LIMIT", retryable: false });
  assert.ok(f.stats.guards > 4);
  for (const now of [() => NaN, () => { throw new Error("PRIVATE"); }]) {
    await assert.rejects(service(mock().storage, now).search({ query: "a" }), { code: "KEYWORD_SEARCH_FAILED" });
  }
});
test("failed reads retain 16 MiB reservations and total body exhaustion returns no partial snapshot", async () => {
  const pages = Array.from({ length: 33 }, (_, i) => ({ id: String(i).padStart(2, "0"), text: "", error: new ProjectError("CONTENT_MISMATCH") }));
  const f = mock([{ id: PROJECT, pages }]);
  await assert.rejects(find(f.storage), { code: "SEARCH_RESOURCE_LIMIT" }); assert.equal(f.stats.reads.length, 32);
  assert.equal((await find(mock([{ id: PROJECT, pages: pages.slice(0, 32) }]).storage)).error.omissionsTotal, 32);
});
test("successful reads refund unused reservation; all nonmatches count toward attempts", async () => {
  const pages = Array.from({ length: 10001 }, (_, i) => ({ id: String(i).padStart(5, "0"), text: "x" }));
  const f = mock([{ id: PROJECT, pages }]);
  await assert.rejects(find(f.storage, "needle", { projectId: PROJECT }), { code: "SEARCH_RESOURCE_LIMIT" });
  assert.equal(f.stats.reads.length, 10000);
});
test("known oversize omits without IO; exact per-file bound is admitted", async () => {
  const text = "x".repeat(MARKDOWN_LIMIT), f = mock([{ id: PROJECT, pages: [{ id: "large", size: MARKDOWN_LIMIT + 1 }, { id: "exact", text }] }]);
  const result = await find(f.storage, "absent");
  assert.equal(result.error.omissions[0].pageId, "large"); assert.deepEqual(f.stats.reads.map((r) => r[1]), ["exact"]);
});
test("successful body work admits exactly 512 MiB and refuses another reserved read", async () => {
  const text = "x".repeat(MARKDOWN_LIMIT);
  const pages = Array.from({ length: 33 }, (_, i) => ({ id: String(i).padStart(2, "0"), text }));
  const exact = mock([{ id: PROJECT, pages: pages.slice(0, 32) }]);
  assert.equal((await find(exact.storage, "absent")).complete, true); assert.equal(exact.stats.reads.length, 32);
  const over = mock([{ id: PROJECT, pages }]);
  await assert.rejects(find(over.storage, "absent"), { code: "SEARCH_RESOURCE_LIMIT" }); assert.equal(over.stats.reads.length, 32);
});
test("retained text budget includes repeated project names and prospective eviction", async () => {
  const largeName = "x".repeat(4 * 1024 * 1024 + 1);
  const groups = [{ id: PROJECT, name: largeName, pages: [{ id: "a", text: "# other\nneedle" }, { id: "z", text: "# needle" }] }];
  const one = await find(mock(groups).storage, "needle", { limit: 1 });
  assert.equal(one.data.results[0].pageId, "z");
  await assert.rejects(find(mock(groups).storage), { code: "SEARCH_RESOURCE_LIMIT" });
  await assert.rejects(find(mock([{ id: PROJECT, pages: [{ id: "p", text: "# needle" + "x".repeat(8 * 1024 * 1024) }] }]).storage), { code: "SEARCH_RESOURCE_LIMIT" });
});

// Native-backed cases exercise the unchanged filesystem/hash/profile authority.
async function fixture(t, ids = [PROJECT], text = "# Needle\nbody") {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "docnest-keyword-")));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const stateDirectory = path.join(root, "profile"), main = path.join(root, "mirrors"), projects = new Map();
  const repository = new SettingsRepository({ stateDirectory }); await repository.setMainFolder(main);
  for (const [i, id] of ids.entries()) {
    const mirror = path.join(main, `p${i}`); await fs.mkdir(path.join(mirror, ".docnest"), { recursive: true });
    await repository.addProject({ rootPageId: id, rootPageUrl: `https://notion.so/${id}`, displayTitle: `Project ${i}`, relativeMirrorFolder: `p${i}`, paused: false });
    const markdownPath = path.join(mirror, "Child.md"), manifestPath = path.join(mirror, ".docnest/manifest.json");
    await fs.writeFile(markdownPath, text);
    await fs.writeFile(manifestPath, JSON.stringify({ version: 1, pages: [{ projectId: id, pageId: PAGE, targetRelativePath: "Child.md", generatedHash: sha(text) }] }));
    projects.set(id, { mirror, markdownPath, manifestPath });
  }
  const settingsPath = path.join(stateDirectory, "settings.json");
  async function change(file, update) {
    const value = JSON.parse(await fs.readFile(file)); update(value);
    await fs.writeFile(`${file}.next`, JSON.stringify(value)); await fs.rename(`${file}.next`, file);
  }
  return { root, stateDirectory, main, settingsPath, projects,
    change: (id, update) => change(projects.get(id).manifestPath, update),
    changeSettings: (update) => change(settingsPath, update),
    store: (options = {}) => createReadOnlyProjectStorage({ stateDirectory, safeFilesystemFactory: nativeFilesystem, ...options }) };
}
function bodyFilesystem(onRead) {
  return { ...fs, async open(name, flags) {
    const handle = await fs.open(name, flags);
    return new Proxy(handle, { get(target, method) {
      if (method === "read" && name.endsWith(".md")) return async (...args) => {
        const result = await target.read(...args); await onRead(name); return result;
      };
      const value = Reflect.get(target, method, target); return typeof value === "function" ? value.bind(target) : value;
    } });
  } };
}
async function inventory(root, relative = "") {
  const file = path.join(root, relative), stat = await fs.lstat(file, { bigint: true });
  const result = { [relative]: { mode: String(stat.mode), mtime: String(stat.mtimeNs), inode: String(stat.ino), device: String(stat.dev),
    links: String(stat.nlink), ...(stat.isFile() ? { hash: sha(await fs.readFile(file)) } : {}) } };
  if (stat.isDirectory()) for (const name of (await fs.readdir(file)).sort()) Object.assign(result, await inventory(root, path.join(relative, name)));
  return result;
}
test("native search excludes unmanaged content/assets/hierarchy and follows committed renames", async (t) => {
  const f = await fixture(t), p = f.projects.get(PROJECT);
  await fs.writeFile(path.join(p.mirror, "Unmanaged.md"), "# Needle");
  await fs.mkdir(path.join(p.mirror, "assets")); await fs.writeFile(path.join(p.mirror, "assets/Other.md"), "# Needle");
  await fs.rename(p.markdownPath, path.join(p.mirror, "Renamed.md"));
  await f.change(PROJECT, (m) => { m.pages[0].targetRelativePath = "Renamed.md";
    m.projects = [{ projectId: PROJECT, rootPageId: PROJECT, authoritativeHierarchy: [{ pageId: PROJECT, parentPageId: null, title: "Root" }, { pageId: "unsynced", parentPageId: PROJECT, title: "Needle" }], content: [] }]; });
  const result = await find(f.store());
  assert.equal(result.complete, true); assert.equal(result.data.matchedPages, 1);
  assert.equal(result.data.results[0].relativePath, "Renamed.md"); assert.equal(result.data.results[0].pageId, NORMAL);
});
for (const kind of ["missing", "hash", "utf8", "oversize"]) test(`native ${kind} page is explicit incomplete coverage, including title-only matching`, async (t) => {
  const text = kind === "utf8" ? Buffer.from([0xff]) : "# \\[Needle\\]";
  const f = await fixture(t, [PROJECT, OTHER], text), p = f.projects.get(PROJECT);
  if (kind === "missing") await fs.unlink(p.markdownPath);
  if (kind === "hash") await fs.writeFile(p.markdownPath, "# PRIVATE_EDIT");
  if (kind === "oversize") await fs.truncate(p.markdownPath, MARKDOWN_LIMIT + 1);
  const result = await find(f.store(), "[needle]");
  assert.equal(result.complete, false);
  const codes = { missing: "MANAGED_FILE_MISSING", hash: "CONTENT_MISMATCH", utf8: "INVALID_MARKDOWN", oversize: "RESOURCE_LIMIT" };
  assert.equal(result.error.omissions[0].code, codes[kind]);
  assert.equal(result.data.returned, kind === "utf8" ? 0 : 1); assert.doesNotMatch(JSON.stringify(result), /PRIVATE_EDIT/);
});
for (const kind of ["traversal", "reserved", "non-markdown", "symlink", "parent-symlink", "hardlink", "fifo"]) test(`native unsafe ${kind} cannot yield trusted results`, async (t) => {
  const f = await fixture(t, [PROJECT, OTHER]), p = f.projects.get(OTHER);
  if (["traversal", "reserved", "non-markdown"].includes(kind)) await f.change(OTHER, (m) => { m.pages[0].targetRelativePath = { traversal: "../Child.md", reserved: ".docnest/Child.md", "non-markdown": "asset.bin" }[kind]; });
  if (kind === "symlink") { await fs.rename(p.markdownPath, `${p.markdownPath}.old`); await fs.symlink(`${p.markdownPath}.old`, p.markdownPath); }
  if (kind === "hardlink") await fs.link(p.markdownPath, `${p.markdownPath}.link`);
  if (kind === "fifo") { await fs.unlink(p.markdownPath); await promisify(execFile)("mkfifo", [p.markdownPath]); }
  if (kind === "parent-symlink") {
    await fs.mkdir(path.join(p.mirror, "real")); await fs.rename(p.markdownPath, path.join(p.mirror, "real/Child.md"));
    await fs.symlink("real", path.join(p.mirror, "alias")); await f.change(OTHER, (m) => { m.pages[0].targetRelativePath = "alias/Child.md"; });
  }
  const result = await find(f.store()); assert.equal(result.complete, false); assert.equal(result.data.returned, 1);
  assert.equal(result.error.omissions[0].scope, "project");
});
for (const kind of ["replace", "edit", "manifest", "settings", "migration", "root", "nonmatching-peer"]) test(`native concurrent ${kind} discards all observations`, async (t) => {
  const f = await fixture(t, [PROJECT, OTHER]), p = f.projects.get(PROJECT); let changed = false;
  if (kind === "nonmatching-peer") {
    const q = f.projects.get(OTHER); await fs.writeFile(q.markdownPath, "# Nothing"); await f.change(OTHER, (m) => { m.pages[0].generatedHash = sha("# Nothing"); });
  }
  const fileSystem = bodyFilesystem(async () => {
    if (changed) return; changed = true;
    if (kind === "replace") { await fs.writeFile(`${p.markdownPath}.next`, "# Needle\nbody"); await fs.rename(`${p.markdownPath}.next`, p.markdownPath); }
    if (kind === "edit") await fs.writeFile(p.markdownPath, "# Newest\nbody");
    if (kind === "manifest") await f.change(PROJECT, (m) => { m.pages = []; });
    if (kind === "settings") await f.changeSettings((s) => { s.projects = []; });
    if (kind === "migration") await fs.writeFile(path.join(f.stateDirectory, "storage-migration.json"), JSON.stringify({ schemaVersion: 1, migration: null }));
    if (kind === "root") await fs.rename(p.mirror, `${p.mirror}.old`);
    if (kind === "nonmatching-peer") await f.change(OTHER, (m) => { m.pages = []; });
  });
  await assert.rejects(find(f.store({ fileSystem })), { code: "SNAPSHOT_CHANGED" }); assert.ok(changed);
});
test("native profiles remain isolated; missing helper/filter errors stay specific", async (t) => {
  const a = await fixture(t), b = await fixture(t, [PROJECT], "# Different");
  assert.equal((await find(a.store())).data.returned, 1); assert.equal((await find(b.store())).data.returned, 0);
  await fs.unlink(b.settingsPath);
  await assert.rejects(find(b.store()), { code: "SETTINGS_NOT_FOUND" });
  await assert.rejects(find(a.store({ safeFilesystemFactory: undefined, helperExecutable: path.join(a.root, "missing") })), { code: "INSPECTION_UNAVAILABLE" });
  await assert.rejects(find(a.store(), "needle", { projectId: "../unsafe" }), { code: "INVALID_IDENTITY" });
});
test("native global manifest failures are partial; scoped queries avoid the unavailable project", async (t) => {
  const f = await fixture(t, [PROJECT, OTHER]); await fs.unlink(f.projects.get(OTHER).manifestPath);
  const result = await find(f.store()); assert.equal(result.complete, false); assert.equal(result.data.returned, 1);
  assert.equal((await find(f.store(), "needle", { projectId: PROJECT })).complete, true);
  await assert.rejects(find(f.store(), "needle", { projectId: OTHER }), { code: "MANIFEST_NOT_FOUND" });
});
test("native normalized identity collisions reject a whole project without salvaging its pages", async (t) => {
  const f = await fixture(t, [PROJECT, OTHER]);
  await f.change(OTHER, (m) => { m.pages.push({ ...m.pages[0], pageId: NORMAL, targetRelativePath: "Missing.md" }); });
  const result = await find(f.store());
  assert.equal(result.complete, false); assert.equal(result.data.returned, 1);
  assert.equal(result.error.omissions[0].code, "INVALID_IDENTITY");
});
test("native guarded process stays offline/read-only and preserves fixture bytes and identities", async (t) => {
  const f = await fixture(t), p = f.projects.get(PROJECT);
  for (const name of ["sync-run.lock", "page-commit.lock", "page-commit-intent.json"]) await fs.writeFile(path.join(p.mirror, ".docnest", name), "RECOVERY_SENTINEL");
  await fs.writeFile(path.join(p.mirror, "Unmanaged.md"), "PRIVATE_UNMANAGED");
  await fs.writeFile(path.join(f.stateDirectory, "latest-runs.json"), "PRIVATE_HISTORY");
  const before = await inventory(f.root);
  const script = `
    const assert = require('node:assert/strict'), Module = require('node:module'), cp = require('node:child_process');
    const fs = require('node:fs'), fsp = require('node:fs/promises');
    const load = Module._load, exec = cp.execFile, open = fsp.open;
    let opened = 0, closed = 0, bodies = 0, inspections = 0; const violations = [];
    const forbidden = () => { violations.push('forbidden'); throw new Error('Forbidden operation'); };
    Module._load = function(name, ...args) {
      if (/electron|credential|sync-project-storage|sync-runtime|notion-reader|latest-run-repository|node:(?:https?|net|tls)/.test(name)) forbidden();
      return load.call(this, name, ...args);
    };
    for (const target of [fs,fsp]) for (const name of ['writeFile','appendFile','mkdir','rm','rmdir','rename','unlink','chmod','chown','truncate','copyFile','link','symlink','createWriteStream']) {
      for (const method of [name,name+'Sync']) if (typeof target[method] === 'function') target[method] = forbidden;
    }
    fsp.open = async (file,flags) => {
      assert.equal(flags & (fs.constants.O_WRONLY|fs.constants.O_RDWR|fs.constants.O_CREAT|fs.constants.O_TRUNC|fs.constants.O_APPEND),0);
      assert.ok(/(?:settings.json|storage-migration.json|manifest.json|Child.md)$/.test(file));
      const handle = await open(file,flags); opened++;
      return new Proxy(handle,{ get(target,method) {
        if (['write','writeFile','appendFile','truncate','chmod','chown'].includes(method)) return forbidden;
        if (method === 'close') return async () => { await target.close(); closed++; };
        if (method === 'read' && file.endsWith('.md')) return async (...args) => { bodies++; return target.read(...args); };
        const value = Reflect.get(target,method,target); return typeof value === 'function' ? value.bind(target) : value;
      } });
    };
    cp.execFile = function(binary,args,...rest) { assert.equal(binary,process.argv[2]); assert.equal(args[0],'inspect'); inspections++; return exec.call(this,binary,args,...rest); };
    globalThis.fetch = forbidden;
    (async () => {
      const { createReadOnlyProjectStorage } = require(process.argv[3]);
      const { createKeywordSearch } = require(process.argv[4]);
      const service = createKeywordSearch({ storage: createReadOnlyProjectStorage({stateDirectory:process.argv[1],helperExecutable:process.argv[2]}) });
      const found = await service.search({query:'needle'}); await found.assertCurrent(); assert.equal(found.complete,true); assert.equal(found.data.returned,1);
      const empty = await service.search({query:'PRIVATE_UNMANAGED'}); assert.equal(empty.complete,true); assert.equal(empty.data.returned,0);
      assert.equal(opened,closed); assert.ok(bodies > 0); assert.ok(inspections > 0); assert.deepEqual(violations,[]);
      console.log(JSON.stringify({opened,closed,bodies,inspections}));
    })().catch((e)=>{console.error(e);process.exitCode=1;});
  `;
  const result = await promisify(execFile)(process.execPath, ["-e", script, f.stateDirectory, nativeFilesystem(f.root).helperExecutable,
    path.resolve(__dirname, "../../packages/storage/src/read-only-project-storage.cjs"), path.resolve(__dirname, "../../packages/storage/src/keyword-search.cjs")], { shell: false });
  assert.equal(result.stderr, ""); assert.ok(JSON.parse(result.stdout).inspections > 0);
  assert.deepEqual(await inventory(f.root), before);
});

for (const kind of ["nonmatch", "discarded", "evicted", "hash-omission", "utf8-omission", "oversize", "missing"]) {
  test(`native scan finalizes original evidence for an earlier ${kind} during a later body read`, async (t) => {
    const f = await fixture(t, [PROJECT]), p = f.projects.get(PROJECT);
    const early = path.join(p.mirror, "Early.md"), entries = [];
    let text = kind === "nonmatch" ? "# Nothing" : "# Other\nneedle";
    if (kind === "discarded") text = "# Prefix needle";
    if (kind === "utf8-omission") text = Buffer.from([0xff]);
    await fs.writeFile(early, text);
    if (kind === "oversize") await fs.truncate(early, MARKDOWN_LIMIT + 1);
    if (kind === "missing") await fs.unlink(early);
    if (kind === "discarded") {
      const winner = "# Needle";
      await fs.writeFile(path.join(p.mirror, "Winner.md"), winner);
      entries.push({ projectId: PROJECT, pageId: "a-winner", targetRelativePath: "Winner.md", generatedHash: sha(winner) });
    }
    entries.push({ projectId: PROJECT, pageId: "b-earlier", targetRelativePath: "Early.md",
      generatedHash: sha(kind === "hash-omission" ? "different bytes" : text) });
    entries.push({ projectId: PROJECT, pageId: "z-trigger", targetRelativePath: "Child.md", generatedHash: sha("# Needle\nbody") });
    await f.change(PROJECT, (m) => { m.pages = entries; });
    let changed = false;
    const fileSystem = bodyFilesystem(async (file) => {
      if (file !== p.markdownPath || changed) return;
      changed = true;
      await fs.writeFile(`${early}.next`, text);
      await fs.rename(`${early}.next`, early);
    });
    await assert.rejects(find(f.store({ fileSystem }), "needle", { projectId: PROJECT, limit: 1 }), (error) => {
      assert.equal(error.code, "SNAPSHOT_CHANGED"); assert.equal(error.data, undefined); return true;
    });
    assert.ok(changed);
  });
}
