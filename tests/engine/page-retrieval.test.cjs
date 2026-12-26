/*
 * Purpose: Checks page retrieval behavior with isolated fixtures and controlled external boundaries.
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
const { createPageRetrieval, PageRetrievalError } = require("../../packages/storage/src/page-retrieval.cjs");
const { createReadOnlyProjectStorage } = require("../../packages/storage/src/read-only-project-storage.cjs");
const { ReadOnlyStorageError } = require("../../packages/platform-macos/src/read-only-files.cjs");
const { SettingsRepository } = require("../../packages/storage/src/settings-repository.cjs");
const { nativeFilesystem, createCommitter } = require("../helpers/native-storage.cjs");
const { createPageCandidate } = require("../../packages/sync-core/src/page-candidate.cjs");

const PROJECT = "11111111-1111-1111-1111-111111111111";
const OTHER = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const THIRD = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const PAGE = "AbCdEf01-2345-6789-abcd-ef0123456789";
const NORMAL = PAGE.replace(/-/g, "").toLowerCase();
const ABSENT = "cccccccccccccccccccccccccccccccc";
const MARKDOWN = "# Authentication \\[guide\\]\n\nSynthetic documentation.\n";
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const query = (storage) => createPageRetrieval({ storage });

async function fixture(t, ids = [PROJECT], bytes = MARKDOWN) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "docnest-page-retrieval-")));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const stateDirectory = path.join(root, "profile"), main = path.join(root, "mirrors");
  const repository = new SettingsRepository({ stateDirectory });
  await repository.setMainFolder(main);
  const projects = new Map();
  for (const [index, id] of ids.entries()) {
    const folder = `Project ${index} 文`, mirror = path.join(main, folder);
    await fs.mkdir(path.join(mirror, ".docnest"), { recursive: true });
    await repository.addProject({ rootPageId: id, rootPageUrl: `https://notion.so/${id}`,
      displayTitle: `Registry ${index}`, relativeMirrorFolder: folder, paused: false });
    const markdownPath = path.join(mirror, "Child.md"), manifestPath = path.join(mirror, ".docnest/manifest.json");
    await fs.writeFile(markdownPath, bytes);
    await fs.writeFile(manifestPath, JSON.stringify({ version: 1, pages: [{ projectId: id,
      pageId: PAGE, targetRelativePath: "Child.md", generatedHash: sha(bytes) }] }));
    projects.set(id, { mirror, markdownPath, manifestPath });
  }
  const settingsPath = path.join(stateDirectory, "settings.json");
  const change = async (file, update) => {
    const value = JSON.parse(await fs.readFile(file)); update(value);
    await fs.writeFile(`${file}.next`, JSON.stringify(value)); await fs.rename(`${file}.next`, file);
  };
  const store = (options = {}) => createReadOnlyProjectStorage({ stateDirectory, safeFilesystemFactory: nativeFilesystem, ...options });
  return { root, stateDirectory, main, settingsPath, projects, repository, store,
    changeSettings: (update) => change(settingsPath, update),
    changeManifest: (id, update) => change(projects.get(id).manifestPath, update) };
}
function state(projectId, pageId = PAGE, title = "Hierarchy title") {
  return { projectId, rootPageId: projectId, authoritativeHierarchy: pageId === projectId
    ? [{ pageId, parentPageId: null, title }]
    : [{ pageId: projectId, parentPageId: null, title: "Root" }, { pageId, parentPageId: projectId, title }], content: [] };
}
function bodyFilesystem(onRead) {
  return { ...fs, async open(name, flags) {
    const handle = await fs.open(name, flags);
    return new Proxy(handle, { get(target, method) {
      if (method === "read" && name.endsWith(".md")) return async (...args) => {
        const result = await target.read(...args); await onRead(name, result); return result;
      };
      const value = Reflect.get(target, method, target); return typeof value === "function" ? value.bind(target) : value;
    } });
  } };
}
async function inventory(root, relative = "") {
  const absolute = path.join(root, relative), stats = await fs.lstat(absolute, { bigint: true });
  const result = { [relative]: { mode: String(stats.mode), mtime: String(stats.mtimeNs), inode: String(stats.ino),
    device: String(stats.dev), links: String(stats.nlink), ...(stats.isFile() ? { hash: sha(await fs.readFile(absolute)) } : {}) } };
  if (stats.isDirectory()) for (const name of (await fs.readdir(absolute)).sort()) {
    Object.assign(result, await inventory(root, path.join(relative, name)));
  }
  return result;
}

for (const input of [NORMAL, PAGE, PAGE.toUpperCase()]) test(`retrieves exact Notion identity ${input}`, async (t) => {
  const f = await fixture(t), service = query(f.store()), result = await service.retrievePage({ pageId: input });
  assert.deepEqual(result.data.page, { projectId: PROJECT, projectName: "Registry 0", pageId: NORMAL,
    title: "Authentication [guide]", titleSource: "markdown", path: f.projects.get(PROJECT).markdownPath,
    relativePath: "Child.md", content: MARKDOWN, contentHash: sha(MARKDOWN), byteLength: Buffer.byteLength(MARKDOWN), contentState: "verified" });
  for (const value of [service, result, result.data, result.data.page]) assert.ok(Object.isFrozen(value));
  assert.deepEqual(Object.keys(result), ["stateDirectory", "data", "assertCurrent"]);
  assert.doesNotMatch(JSON.stringify(result.data), /rootPageUrl|workspaceId|sourceMap|ownershipId|settings|fileIdentity/);
  assert.deepEqual(JSON.parse(JSON.stringify(result.data)), result.data);
  await result.assertCurrent();
});

for (const pageId of [undefined, null, 123, {}, "", "page", "abcdef", `https://notion.so/${NORMAL}`, ` ${NORMAL}`,
  `${NORMAL}\n`, `${NORMAL}\r`, `${NORMAL}\0`, `../${NORMAL}`, `page:${NORMAL}`, NORMAL.slice(1), NORMAL + "f",
  "abcd-ef0123456789abcdef0123456789"]) test(`rejects invalid public ID ${JSON.stringify(pageId)} before IO`, async () => {
  const forbidden = () => assert.fail("Invalid input reached storage");
  await assert.rejects(query({ readSettings: forbidden, readManifest: forbidden }).retrievePage({ pageId }),
    { code: "INVALID_PAGE_ID", retryable: false });
});

test("validates factory and mode before IO", async () => {
  for (const options of [undefined, {}, { storage: {} }]) assert.throws(() => createPageRetrieval(options), TypeError);
  const forbidden = () => assert.fail("Invalid mode reached storage");
  await assert.rejects(query({ readSettings: forbidden, readManifest: forbidden }).retrievePage({ pageId: PAGE, mode: "json" }), TypeError);
});

test("retrieves a page committed by the existing writer, including legacy-compatible metadata", async (t) => {
  const f = await fixture(t), p = f.projects.get(PROJECT);
  await fs.unlink(p.manifestPath); await fs.unlink(p.markdownPath);
  const committed = await createCommitter().commit({ storageRoot: p.mirror,
    candidate: createPageCandidate({ projectId: PROJECT, pageId: PAGE, targetRelativePath: "Child.md", markdown: MARKDOWN }) });
  assert.equal(committed.status, "committed");
  assert.equal((await query(f.store()).retrievePage({ pageId: PAGE, projectId: PROJECT })).data.page.content, MARKDOWN);
});

test("scoped lookup selects UUID aliases and never probes an unrelated broken project", async (t) => {
  const f = await fixture(t, [PROJECT, OTHER]), storage = f.store(), calls = [];
  await fs.writeFile(f.projects.get(OTHER).manifestPath, "PRIVATE_INVALID_MANIFEST");
  const service = query({ readSettings: () => assert.fail("Scoped lookup must not enumerate registry"),
    readManifest(id) { calls.push(id); return storage.readManifest(id); } });
  const result = await service.retrievePage({ pageId: PAGE, projectId: PROJECT.replace(/-/g, "") });
  assert.equal(result.data.page.projectId, PROJECT); assert.equal(calls.length, 1);
  await assert.rejects(service.retrievePage({ pageId: PAGE, projectId: "unknown" }), { code: "PROJECT_NOT_FOUND" });
  await assert.rejects(service.retrievePage({ pageId: PAGE, projectId: "../mirror" }), { code: "INVALID_IDENTITY" });
});

test("supports exact opaque registry project identities", async (t) => {
  const f = await fixture(t, ["legacy-project"]);
  assert.equal((await query(f.store()).retrievePage({ pageId: PAGE, projectId: "legacy-project" })).data.page.projectId, "legacy-project");
});

test("fresh retrieval follows renamed/reparented pages and relocated registered mirrors", async (t) => {
  const f = await fixture(t), p = f.projects.get(PROJECT), service = query(f.store());
  const old = await service.retrievePage({ pageId: PAGE });
  await fs.mkdir(path.join(p.mirror, "Moved 文"));
  await fs.rename(p.markdownPath, path.join(p.mirror, "Moved 文/index.md"));
  await f.changeManifest(PROJECT, (value) => { value.pages[0].targetRelativePath = "Moved 文/index.md"; });
  await assert.rejects(old.assertCurrent(), { code: "SNAPSHOT_CHANGED", retryable: true });
  const movedMirror = path.join(f.main, "Renamed project");
  await fs.rename(p.mirror, movedMirror);
  await f.changeSettings((value) => { value.projects[0].relativeMirrorFolder = "Renamed project"; });
  const current = await service.retrievePage({ pageId: PAGE });
  assert.equal(current.data.page.path, path.join(movedMirror, "Moved 文/index.md"));
  assert.equal(current.data.page.pageId, NORMAL);
});

for (const mode of ["content", "path"]) test(`${mode} mode verifies content and rejects local edits and wrong committed hashes`, async (t) => {
  const f = await fixture(t), service = query(f.store());
  const result = await service.retrievePage({ pageId: PAGE, mode });
  assert.equal(result.data.page.content, mode === "path" ? null : MARKDOWN);
  assert.equal(result.data.page.contentHash, sha(MARKDOWN));
  await fs.writeFile(f.projects.get(PROJECT).markdownPath, MARKDOWN.replace("Synthetic", "Different"));
  await assert.rejects(service.retrievePage({ pageId: PAGE, mode }), { code: "CONTENT_MISMATCH", retryable: false });
  await fs.writeFile(f.projects.get(PROJECT).markdownPath, MARKDOWN);
  await f.changeManifest(PROJECT, (value) => { value.pages[0].generatedHash = "0".repeat(64); });
  await assert.rejects(service.retrievePage({ pageId: PAGE, mode }), { code: "CONTENT_MISMATCH" });
});

test("distinguishes unknown, hierarchy-only, and missing committed Markdown pages", async (t) => {
  const f = await fixture(t), service = query(f.store());
  await assert.rejects(service.retrievePage({ pageId: ABSENT }), { code: "PAGE_NOT_FOUND", retryable: false });
  await f.changeManifest(PROJECT, (value) => { value.projects = [state(PROJECT, ABSENT)]; });
  await assert.rejects(service.retrievePage({ pageId: ABSENT }), { code: "PAGE_NOT_SYNCED", retryable: false });
  await fs.unlink(f.projects.get(PROJECT).markdownPath);
  for (const mode of ["content", "path"]) await assert.rejects(service.retrievePage({ pageId: PAGE, mode }),
    { code: "MANAGED_FILE_MISSING", retryable: true });
});

test("empty registry and valid empty manifest are complete empty scopes", async (t) => {
  const empty = await fixture(t, []);
  await assert.rejects(query(empty.store()).retrievePage({ pageId: PAGE }), { code: "PAGE_NOT_FOUND" });
  const f = await fixture(t);
  await f.changeManifest(PROJECT, (value) => { value.pages = []; });
  await assert.rejects(query(f.store()).retrievePage({ pageId: PAGE }), { code: "PAGE_NOT_FOUND" });
});

for (const drift of ["none", "missing", "modified"]) test(`multiple project matches remain ambiguous with ${drift} candidate drift`, async (t) => {
  const f = await fixture(t, [OTHER, PROJECT]);
  if (drift === "missing") await fs.unlink(f.projects.get(OTHER).markdownPath);
  if (drift === "modified") await fs.writeFile(f.projects.get(OTHER).markdownPath, "local edit");
  let reads = 0;
  await assert.rejects(query(f.store({ fileSystem: bodyFilesystem(() => { reads++; }) })).retrievePage({ pageId: PAGE }), (error) => {
    assert.equal(error.code, "AMBIGUOUS_PAGE");
    assert.deepEqual(error.details, { candidates: [{ projectId: PROJECT, name: "Registry 1" },
      { projectId: OTHER, name: "Registry 0" }], matchesComplete: true });
    assert.doesNotMatch(JSON.stringify(error), /Child.md|contentHash/); assert.ok(Object.isFrozen(error.details.candidates)); return true;
  });
  assert.equal(reads, 0);
});

for (const broken of ["missing", "corrupt", "unsafe", "unavailable"]) test(`global lookup refuses uniqueness/absence with ${broken} peer manifest`, async (t) => {
  const f = await fixture(t, [PROJECT, OTHER]), peer = f.projects.get(OTHER);
  const expected = { missing: "MANIFEST_NOT_FOUND", corrupt: "INVALID_MANIFEST", unsafe: "UNSAFE_PATH", unavailable: "ROOT_UNAVAILABLE" }[broken];
  if (broken === "missing") await fs.unlink(peer.manifestPath);
  if (broken === "corrupt") await fs.writeFile(peer.manifestPath, "PRIVATE_BROKEN_JSON");
  if (broken === "unsafe") { await fs.rename(peer.manifestPath, `${peer.manifestPath}.original`); await fs.symlink(`${peer.manifestPath}.original`, peer.manifestPath); }
  if (broken === "unavailable") await fs.rename(peer.mirror, `${peer.mirror}.unavailable`);
  const service = query(f.store());
  for (const pageId of [PAGE, ABSENT]) await assert.rejects(service.retrievePage({ pageId }), (error) => {
    assert.equal(error.code, "INCOMPLETE_PAGE_LOOKUP");
    assert.deepEqual(error.details.blockedProjects, [{ projectId: OTHER, code: expected, retryable: broken === "missing" }]);
    assert.equal(error.retryable, broken === "missing"); assert.doesNotMatch(JSON.stringify(error), /PRIVATE|Child.md|contentHash/); return true;
  });
});

test("proven ambiguity takes precedence over incomplete coverage", async (t) => {
  const f = await fixture(t, [THIRD, OTHER, PROJECT]); await fs.unlink(f.projects.get(THIRD).manifestPath);
  await assert.rejects(query(f.store()).retrievePage({ pageId: PAGE }), (error) => {
    assert.equal(error.code, "AMBIGUOUS_PAGE"); assert.equal(error.details.matchesComplete, false);
    assert.equal(error.details.candidates.length, 2); return true;
  });
});

test("fresh manifest evidence can replace a failed catalog observation", async (t) => {
  const f = await fixture(t), original = f.store(); let calls = 0;
  const storage = { readSettings: original.readSettings, async readManifest(id) {
    if (++calls === 1) { const { ReadOnlyProjectStorageError } = require("../../packages/storage/src/read-only-project-storage.cjs");
      throw new ReadOnlyProjectStorageError("MANIFEST_NOT_FOUND", true); }
    return original.readManifest(id);
  } };
  assert.equal((await query(storage).retrievePage({ pageId: PAGE })).data.page.pageId, NORMAL);
  assert.equal(calls, 2);
});

for (const relative of ["../escape.md", "/outside.md", "a/../Child.md", "a//Child.md", "bad\\Child.md", ".docnest/secret.md", "asset.png"]) {
  test(`rejects managed path ${JSON.stringify(relative)}`, async (t) => {
    const f = await fixture(t); await f.changeManifest(PROJECT, (value) => { value.pages[0].targetRelativePath = relative; });
    await assert.rejects(query(f.store()).retrievePage({ pageId: PAGE, projectId: PROJECT }),
      (error) => ["INVALID_MANIFEST", "INVALID_PATH"].includes(error.code));
  });
}

for (const kind of ["final", "intermediate", "hardlink"]) test(`rejects ${kind} escape or unsafe managed file`, async (t) => {
  const f = await fixture(t), p = f.projects.get(PROJECT), outside = path.join(f.root, "outside");
  await fs.mkdir(outside); await fs.writeFile(path.join(outside, "Secret.md"), MARKDOWN);
  if (kind === "intermediate") {
    await fs.symlink(outside, path.join(p.mirror, "escape"));
    await f.changeManifest(PROJECT, (value) => { value.pages[0].targetRelativePath = "escape/Secret.md"; });
  } else {
    await fs.unlink(p.markdownPath);
    await fs[kind === "final" ? "symlink" : "link"](path.join(outside, "Secret.md"), p.markdownPath);
  }
  await assert.rejects(query(f.store()).retrievePage({ pageId: PAGE, projectId: PROJECT }), { code: "UNSAFE_PATH" });
});

for (const kind of ["schema", "identity", "foreign", "alias"]) test(`rejects invalid stored ${kind} metadata`, async (t) => {
  const f = await fixture(t); await f.changeManifest(PROJECT, (value) => {
    if (kind === "schema") value.version = 99;
    if (kind === "identity") value.pages[0].pageId = "../page";
    if (kind === "foreign") value.pages[0].projectId = OTHER;
    if (kind === "alias") value.pages.push({ ...value.pages[0], pageId: NORMAL, targetRelativePath: "Other.md" });
  });
  await assert.rejects(query(f.store()).retrievePage({ pageId: PAGE, projectId: PROJECT }),
    { code: ["identity", "alias"].includes(kind) ? "INVALID_IDENTITY" : "INVALID_MANIFEST" });
});

for (const bytes of ["", "\uFEFF# Unicode 文\r\n\r\nBody 😀", "# No final LF", "plain\rbody\n"]) test(`preserves exact UTF-8 bytes ${JSON.stringify(bytes)}`, async (t) => {
  const f = await fixture(t, [PROJECT], bytes), read = (await query(f.store()).retrievePage({ pageId: PAGE })).data.page;
  assert.deepEqual(Buffer.from(read.content), Buffer.from(bytes)); assert.equal(read.byteLength, Buffer.byteLength(bytes));
  assert.equal(read.contentHash, sha(bytes));
});

for (const mode of ["content", "path"]) test(`rejects hash-matching invalid UTF-8 in ${mode} mode`, async (t) => {
  const f = await fixture(t, [PROJECT], Buffer.from([0x23, 0x20, 0xff]));
  await assert.rejects(query(f.store()).retrievePage({ pageId: PAGE, mode }), { code: "INVALID_MARKDOWN" });
});

test("selects only generated-heading escapes and labeled hierarchy/project/filename title fallbacks", async (t) => {
  const f = await fixture(t, [PROJECT], "# A \\*B\\* \\q \\\\ \\<C\\>\n"), service = query(f.store());
  assert.equal((await service.retrievePage({ pageId: PAGE })).data.page.title, "A *B* \\q \\ <C>");
  const body = "legacy body without H1";
  await fs.writeFile(f.projects.get(PROJECT).markdownPath, body);
  await f.changeManifest(PROJECT, (value) => { value.pages[0].generatedHash = sha(body); value.projects = [state(PROJECT)]; });
  let page = (await service.retrievePage({ pageId: PAGE })).data.page;
  assert.equal(page.titleSource, "hierarchy"); assert.equal(page.title, "Hierarchy title");
  await f.changeManifest(PROJECT, (value) => { delete value.projects; });
  page = (await service.retrievePage({ pageId: PAGE })).data.page;
  assert.equal(page.titleSource, "filename"); assert.equal(page.title, "Child");
  await f.changeManifest(PROJECT, (value) => { value.pages[0].pageId = PROJECT; });
  page = (await service.retrievePage({ pageId: PROJECT })).data.page;
  assert.equal(page.titleSource, "project"); assert.equal(page.title, "Registry 0");
});

for (const mutation of ["replace", "edit", "manifest", "settings", "migration"]) test(`rejects concurrent ${mutation} during descriptor body read`, async (t) => {
  const f = await fixture(t), p = f.projects.get(PROJECT); let changed = false;
  const fileSystem = bodyFilesystem(async () => {
    if (changed) return; changed = true;
    if (mutation === "replace") { await fs.writeFile(`${p.markdownPath}.next`, MARKDOWN); await fs.rename(`${p.markdownPath}.next`, p.markdownPath); }
    if (mutation === "edit") await fs.writeFile(p.markdownPath, MARKDOWN.replace("Synthetic", "Different"));
    if (mutation === "manifest") await f.changeManifest(PROJECT, (value) => { value.pages[0].ownershipId = "new-generation"; });
    if (mutation === "settings") await f.changeSettings((value) => { value.globallyPaused = !value.globallyPaused; });
    if (mutation === "migration") await fs.writeFile(path.join(f.stateDirectory, "storage-migration.json"), JSON.stringify({ schemaVersion: 1, migration: null }));
  });
  await assert.rejects(query(f.store({ fileSystem })).retrievePage({ pageId: PAGE, projectId: PROJECT }), { code: "SNAPSHOT_CHANGED", retryable: true });
  assert.ok(changed);
});

for (const mutation of ["manifest", "remove-project", "add-project", "private-settings", "mirror-remove"]) test(`global scope rejects ${mutation} after fresh snapshot acquisition`, async (t) => {
  const f = await fixture(t, [PROJECT, OTHER]), original = f.store();
  await f.changeManifest(OTHER, (value) => { value.pages = []; });
  let calls = 0;
  const storage = { readSettings: original.readSettings, async readManifest(id) {
    const snapshot = await original.readManifest(id);
    if (++calls === 4) {
      if (mutation === "manifest") await f.changeManifest(OTHER, (value) => {
        value.pages = [{ projectId: OTHER, pageId: PAGE, targetRelativePath: "Child.md", generatedHash: sha(MARKDOWN) }];
      });
      if (mutation === "remove-project") await f.changeSettings((value) => { value.projects.pop(); });
      if (mutation === "add-project") await f.changeSettings((value) => { value.projects.push({ ...value.projects[0], rootPageId: THIRD, relativeMirrorFolder: "third" }); });
      if (mutation === "private-settings") await f.changeSettings((value) => { value.startAtLogin = !value.startAtLogin; });
      if (mutation === "mirror-remove") await fs.rename(f.projects.get(PROJECT).mirror, `${f.projects.get(PROJECT).mirror}.removed`);
    }
    return snapshot;
  } };
  await assert.rejects(query(storage).retrievePage({ pageId: PAGE }), { code: "SNAPSHOT_CHANGED", retryable: true });
  assert.equal(calls, 4);
});

test("registry changes during a failed project read are fatal, not incomplete lookup", async (t) => {
  const f = await fixture(t), original = f.store(); let calls = 0;
  const storage = { readSettings: original.readSettings, async readManifest(id) {
    if (++calls === 2) {
      await f.changeSettings((value) => { value.projects = []; });
      return original.readManifest(id);
    }
    return original.readManifest(id);
  } };
  await assert.rejects(query(storage).retrievePage({ pageId: PAGE }), { code: "SNAPSHOT_CHANGED" });
});

test("missing files unrelated to the requested identity do not prevent retrieval", async (t) => {
  const f = await fixture(t); await f.changeManifest(PROJECT, (value) => {
    value.pages.push({ projectId: PROJECT, pageId: ABSENT, targetRelativePath: "Missing.md", generatedHash: sha("") });
  });
  assert.equal((await query(f.store()).retrievePage({ pageId: PAGE })).data.page.content, MARKDOWN);
});

test("missing native helper and invalid migration are explicit fatal failures without fallback", async (t) => {
  const f = await fixture(t);
  const missing = query(f.store({ safeFilesystemFactory: undefined, helperExecutable: path.join(f.root, "absent-helper") }));
  await assert.rejects(missing.retrievePage({ pageId: PAGE }), { code: "INSPECTION_UNAVAILABLE" });
  await fs.writeFile(path.join(f.stateDirectory, "storage-migration.json"), "PRIVATE_MIGRATION");
  await assert.rejects(query(f.store()).retrievePage({ pageId: PAGE }), { code: "INVALID_MIGRATION" });
});

test("selected profiles with identical identities stay isolated, including failed selection", async (t) => {
  const a = await fixture(t), b = await fixture(t, [PROJECT], "# Profile B\n");
  const before = await inventory(a.root);
  assert.equal((await query(a.store()).retrievePage({ pageId: PAGE })).data.page.content, MARKDOWN);
  assert.equal((await query(b.store()).retrievePage({ pageId: PAGE })).data.page.title, "Profile B");
  await fs.unlink(b.settingsPath);
  await assert.rejects(query(b.store()).retrievePage({ pageId: PAGE }), { code: "SETTINGS_NOT_FOUND" });
  assert.deepEqual(await inventory(a.root), before);
});

test("sanitizes unexpected errors and recognized errors with private properties", async () => {
  for (const error of [Object.assign(new Error("PRIVATE_SECRET"), { code: "INVALID_MANIFEST", cause: "PRIVATE_SECRET" }),
    Object.assign(new ReadOnlyStorageError("READ_FAILED"), { message: "PRIVATE_SECRET", cause: "PRIVATE_SECRET" })]) {
    const storage = { readSettings() { throw error; }, readManifest() { throw error; } };
    await assert.rejects(query(storage).retrievePage({ pageId: PAGE, projectId: PROJECT }), (safe) => {
      assert.equal(safe.code, error instanceof ReadOnlyStorageError ? "READ_FAILED" : "PAGE_RETRIEVAL_FAILED");
      assert.doesNotMatch(safe.message + JSON.stringify(safe), /PRIVATE_SECRET/); assert.equal(safe.cause, undefined); return true;
    });
  }
  assert.equal(new PageRetrievalError("unexpected").code, "PAGE_RETRIEVAL_FAILED");
});

test("a unique global match reads exactly that project's body and ignores hierarchy-only peers", async (t) => {
  const f = await fixture(t, [PROJECT, OTHER]);
  await f.changeManifest(PROJECT, (value) => { value.pages = []; value.projects = [state(PROJECT)]; });
  const bodies = new Set();
  const result = await query(f.store({ fileSystem: bodyFilesystem((file) => { bodies.add(file); }) })).retrievePage({ pageId: PAGE });
  assert.equal(result.data.page.projectId, OTHER); assert.equal(result.data.page.projectName, "Registry 1");
  assert.deepEqual([...bodies], [f.projects.get(OTHER).markdownPath]);
});

test("global helper failure after registry discovery remains an explicit incomplete-lookup blocker", async (t) => {
  const f = await fixture(t), original = f.store(); let calls = 0;
  const storage = { readSettings: original.readSettings, async readManifest(id) {
    if (++calls === 2) throw new ReadOnlyStorageError("INSPECTION_UNAVAILABLE");
    return original.readManifest(id);
  } };
  await assert.rejects(query(storage).retrievePage({ pageId: PAGE }), (error) => {
    assert.equal(error.code, "INCOMPLETE_PAGE_LOOKUP");
    assert.deepEqual(error.details.blockedProjects, [{ projectId: PROJECT, code: "INSPECTION_UNAVAILABLE", retryable: false }]);
    return true;
  });
});

for (const kind of ["profile", "settings", "membership", "result"]) test(`rejects unexpected mixed ${kind} dependency observations`, async (t) => {
  const f = await fixture(t, [PROJECT, OTHER]), original = f.store(); let calls = 0;
  const storage = { readSettings: original.readSettings, async readManifest(id) {
    const snapshot = await original.readManifest(id); calls++;
    if (calls !== 4) return snapshot;
    if (kind === "profile") return { ...snapshot, stateDirectory: path.join(f.root, "other-profile") };
    if (kind === "result") return { ...snapshot, readManagedMarkdown: null };
    const settings = { ...snapshot.settings, projects: snapshot.settings.projects.map((project) => ({ ...project })) };
    if (kind === "settings") settings.globallyPaused = !settings.globallyPaused;
    if (kind === "membership") settings.projects[1].displayTitle = "Different registry name";
    return { ...snapshot, settings };
  } };
  await assert.rejects(query(storage).retrievePage({ pageId: PAGE }),
    { code: ["profile", "result"].includes(kind) ? "PAGE_RETRIEVAL_FAILED" : "SNAPSHOT_CHANGED" });
});

for (const code of ["INSPECTION_UNAVAILABLE", "READ_FAILED", "UNSAFE_PATH", "SNAPSHOT_CHANGED"]) {
  test(`final guard ${code} discards verified content and sanitizes the failure`, async (t) => {
    const f = await fixture(t), original = f.store(); let read = false, bodyReads = 0, manifestReads = 0;
    const storage = { readSettings: original.readSettings, async readManifest(id) {
      manifestReads++;
      const snapshot = await original.readManifest(id);
      return { ...snapshot, async readManagedMarkdown(pageId) {
        bodyReads++; const result = await snapshot.readManagedMarkdown(pageId); read = true; return result;
      }, async assertCurrent() {
        if (read) throw Object.assign(new ReadOnlyStorageError(code, code === "SNAPSHOT_CHANGED"), { message: "PRIVATE_FINAL_GUARD", cause: "PRIVATE_CAUSE" });
        await snapshot.assertCurrent();
      } };
    } };
    await assert.rejects(query(storage).retrievePage({ pageId: PAGE, projectId: PROJECT, mode: "path" }), (error) => {
      assert.equal(error.code, code); assert.doesNotMatch(error.message + JSON.stringify(error), /PRIVATE|Child.md|contentHash/);
      assert.equal(error.cause, undefined); return true;
    });
    assert.equal(bodyReads, 1); assert.equal(manifestReads, 1);
  });
}

test("returned aggregate guard retains nonmatching manifest evidence", async (t) => {
  const f = await fixture(t, [PROJECT, OTHER]);
  await f.changeManifest(OTHER, (value) => { value.pages = []; });
  const result = await query(f.store()).retrievePage({ pageId: PAGE });
  await f.changeManifest(OTHER, (value) => { value.pages = [{ projectId: OTHER, pageId: PAGE,
    targetRelativePath: "Child.md", generatedHash: sha(MARKDOWN) }]; });
  await assert.rejects(result.assertCurrent(), { code: "SNAPSHOT_CHANGED", retryable: true });
});

test("unrecognized managed-read results fail with a fixed error", async (t) => {
  const f = await fixture(t), original = f.store();
  const storage = { readSettings: original.readSettings, async readManifest(id) {
    const snapshot = await original.readManifest(id);
    return { ...snapshot, async readManagedMarkdown(pageId) {
      return { ...await snapshot.readManagedMarkdown(pageId), path: "/PRIVATE_UNVERIFIED_PATH" };
    } };
  } };
  await assert.rejects(query(storage).retrievePage({ pageId: PAGE, projectId: PROJECT }), (error) => {
    assert.equal(error.code, "PAGE_RETRIEVAL_FAILED"); assert.doesNotMatch(error.message, /PRIVATE/); return true;
  });
});

test("production helper retrieval is strictly read-only, offline, and preserves every fixture byte and identity", async (t) => {
  const f = await fixture(t), p = f.projects.get(PROJECT);
  for (const name of ["page-commit.lock", "sync-run.lock", "page-commit-intent.json"]) await fs.writeFile(path.join(p.mirror, ".docnest", name), "RECOVERY_SENTINEL");
  await fs.writeFile(path.join(p.mirror, "Unmanaged.md"), "PRIVATE_UNMANAGED");
  await fs.mkdir(path.join(p.mirror, "assets")); await fs.writeFile(path.join(p.mirror, "assets/image.bin"), Buffer.from([0, 1, 255]));
  await fs.writeFile(path.join(f.stateDirectory, "latest-runs.json"), "PRIVATE_HISTORY");
  const directories = [f.stateDirectory, f.main, p.mirror, path.join(p.mirror, ".docnest"), path.join(p.mirror, "assets")];
  for (const directory of directories) await fs.chmod(directory, 0o500);
  try {
    const before = await inventory(f.root);
    const script = `
      const assert = require('node:assert/strict'), Module = require('node:module'), cp = require('node:child_process');
      const fs = require('node:fs'), fsp = require('node:fs/promises');
      const load = Module._load, exec = cp.execFile, open = fsp.open;
      let bodies = 0, inspections = 0, opened = 0, closed = 0;
      const violations = [];
      const forbidden = (message) => { violations.push(message); throw new Error(message); };
      Module._load = function(name, ...args) {
        if (/electron|credential|sync-project-storage|sync-runtime|sync-coordinator|notion-reader|latest-run-repository|node:(?:https?|net|tls)/.test(name)) forbidden('Forbidden import');
        return load.call(this, name, ...args);
      };
      for (const target of [fs, fsp]) for (const name of ['writeFile','appendFile','mkdir','rm','rmdir','rename','unlink','chmod','chown','truncate','copyFile','link','symlink','createWriteStream']) {
        for (const method of [name, name + 'Sync']) if (typeof target[method] === 'function') target[method] = () => forbidden('Filesystem mutation');
      }
      fsp.open = async (file, flags) => {
        assert.equal(flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_APPEND), 0);
        assert.ok(/(?:settings.json|storage-migration.json|manifest.json|Child.md)$/.test(file));
        const handle = await open(file, flags); opened++;
        return new Proxy(handle, { get(target, method) {
          if (['write','writeFile','appendFile','truncate','chmod','chown'].includes(method)) return () => forbidden('Descriptor mutation');
          if (method === 'close') return async () => { await target.close(); closed++; };
          if (method === 'read' && file.endsWith('.md')) return async (...args) => { bodies++; return target.read(...args); };
          const value = Reflect.get(target, method, target); return typeof value === 'function' ? value.bind(target) : value;
        } });
      };
      cp.execFile = function(binary, args, ...rest) {
        assert.equal(binary, process.argv[2]); assert.equal(args[0], 'inspect'); inspections++;
        return exec.call(this, binary, args, ...rest);
      };
      globalThis.fetch = () => forbidden('Network request');
      (async () => {
        const { createReadOnlyProjectStorage } = require(process.argv[3]);
        const { createPageRetrieval } = require(process.argv[4]);
        const storage = createReadOnlyProjectStorage({ stateDirectory: process.argv[1], helperExecutable: process.argv[2] });
        const service = createPageRetrieval({ storage });
        for (const mode of ['content','path']) {
          const result = await service.retrievePage({ pageId: process.argv[5], mode });
          await result.assertCurrent(); assert.equal(result.data.page.contentState, 'verified');
          assert.equal(result.data.page.content === null, mode === 'path');
        }
        await assert.rejects(service.retrievePage({ pageId: process.argv[6] }), { code: 'PAGE_NOT_FOUND' });
        assert.ok(bodies > 0); assert.ok(inspections > 0); assert.equal(opened, closed); assert.deepEqual(violations, []);
        console.log(JSON.stringify({ bodies, inspections, opened, closed }));
      })().catch((error) => { console.error(error); process.exitCode = 1; });
    `;
    const result = await promisify(execFile)(process.execPath, ["-e", script, f.stateDirectory,
      nativeFilesystem(f.root).helperExecutable, path.resolve(__dirname, "../../packages/storage/src/read-only-project-storage.cjs"),
      path.resolve(__dirname, "../../packages/storage/src/page-retrieval.cjs"), PAGE, ABSENT], { shell: false });
    assert.equal(result.stderr, ""); assert.ok(JSON.parse(result.stdout).bodies > 0);
    assert.deepEqual(await inventory(f.root), before);
  } finally { for (const directory of directories) await fs.chmod(directory, 0o700); }
});
