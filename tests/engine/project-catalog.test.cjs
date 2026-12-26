/*
 * Purpose: Checks project catalog behavior with isolated fixtures and controlled external boundaries.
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
const { createProjectCatalog, ProjectCatalogError } = require("../../packages/storage/src/project-catalog.cjs");
const { createReadOnlyProjectStorage, ReadOnlyProjectStorageError } = require("../../packages/storage/src/read-only-project-storage.cjs");
const { ReadOnlyStorageError } = require("../../packages/platform-macos/src/read-only-files.cjs");
const { SettingsRepository } = require("../../packages/storage/src/settings-repository.cjs");
const { nativeFilesystem, createCommitter } = require("../helpers/native-storage.cjs");
const { createPageCandidate } = require("../../packages/sync-core/src/page-candidate.cjs");
const { createSourceMap } = require("../../packages/sync-core/src/source-map.cjs");

const PROJECT = "ABCDEFAB-CDEF-ABCD-EFAB-CDEFABCDEFAB";
const OTHER = "22222222222222222222222222222222";
const PAGE = "33333333-3333-3333-3333-333333333333";
const SYNC = "2026-10-29T12:30:00.000Z";
const available = { status: "available", code: null, retryable: false };
const sha = (value) => createHash("sha256").update(value).digest("hex");
const catalog = (storage) => createProjectCatalog({ storage });
const row = (snapshot, id = PROJECT) => snapshot.data.projects.find((project) => project.projectId === id);

async function fixture(t, ids = [PROJECT]) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "docnest-catalog-")));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const stateDirectory = path.join(root, "selected profile"), main = path.join(root, "mirrors เอกสาร");
  const repository = new SettingsRepository({ stateDirectory });
  await repository.setMainFolder(main);
  const mirrors = new Map();
  for (const [index, id] of ids.entries()) {
    const folder = `nested/project-${index}`, mirror = path.join(main, folder);
    mirrors.set(id, mirror);
    await fs.mkdir(mirror, { recursive: true });
    await repository.addProject({ rootPageId: id, rootPageUrl: "https://notion.so/synthetic-root",
      displayTitle: `Display name ${index}`, relativeMirrorFolder: folder, paused: true });
    const markdown = "# Managed page\n\nSynthetic content.\n";
    const candidate = createPageCandidate({ projectId: id, pageId: PAGE, targetRelativePath: "Child.md", markdown,
      sourceMap: createSourceMap({ notionPageId: PAGE, markdown, blocks: [] }) });
    assert.equal((await createCommitter().commit({ storageRoot: mirror, candidate })).status, "committed");
  }
  const settingsPath = path.join(stateDirectory, "settings.json");
  const manifestPath = (id = PROJECT) => path.join(mirrors.get(id), ".docnest/manifest.json");
  async function update(file, mutate) {
    const value = JSON.parse(await fs.readFile(file)); mutate(value);
    const temporary = `${file}.replacement`;
    await fs.writeFile(temporary, JSON.stringify(value)); await fs.rename(temporary, file);
  }
  const changeSettings = (mutate) => update(settingsPath, mutate);
  const changeManifest = (mutate, id = PROJECT) => update(manifestPath(id), mutate);
  const store = (options = {}) => createReadOnlyProjectStorage({ stateDirectory, safeFilesystemFactory: nativeFilesystem, ...options });
  const list = (options) => catalog(store(options)).listProjects();
  return { root, stateDirectory, main, mirrors, settingsPath, manifestPath, changeSettings, changeManifest, store, list };
}
function projectState(lastSuccessfulSyncAt = SYNC) {
  return { projectId: PROJECT, rootPageId: PROJECT, authoritativeHierarchy: [], content: [],
    lastSuccessfulSyncAt, lastFullReconciliationAt: "2026-10-30T10:00:00.000Z",
    lastHierarchyDiscovery: { completedAt: "2026-10-30T11:00:00.000Z", complete: true } };
}
async function inventory(root, relative = "") {
  const absolute = path.join(root, relative), stats = await fs.lstat(absolute, { bigint: true });
  const result = { [relative]: { mode: String(stats.mode), mtime: String(stats.mtimeNs),
    inode: String(stats.ino), links: String(stats.nlink),
    ...(stats.isFile() ? { hash: sha(await fs.readFile(absolute)) } : {}) } };
  if (stats.isDirectory()) {
    for (const name of (await fs.readdir(absolute)).sort()) Object.assign(result, await inventory(root, path.join(relative, name)));
  }
  return result;
}
function stub(ids = [PROJECT]) {
  const projects = ids.map((id) => Object.freeze({ rootPageId: id, displayTitle: "Same name", relativeMirrorFolder: id, paused: false }));
  const settings = Object.freeze({ schemaVersion: 1, mainFolder: "/mirrors", globallyPaused: false, projects: Object.freeze(projects) });
  const anchor = { stateDirectory: "/profile", settings, assertCurrent: async () => {} };
  const snapshot = (id) => ({ ...anchor, project: projects.find((project) => project.rootPageId === id),
    mirrorRoot: `/validated/${id}`, manifest: { version: 1, pages: [], projectState: null } });
  return { anchor, snapshot, readSettings: async () => anchor, readManifest: async (id) => snapshot(id) };
}

test("one project maps exact registry identity/name and validated nested mirror; only committed ordinary-sync time is used", async (t) => {
  const f = await fixture(t);
  await f.changeSettings((settings) => { settings.globallyPaused = true; });
  await f.changeManifest((manifest) => { manifest.projects = [projectState()]; });
  await fs.writeFile(path.join(f.stateDirectory, "latest-runs.json"), "PRIVATE_INVALID_HISTORY");
  const snapshot = await f.list();
  assert.equal(snapshot.stateDirectory, f.stateDirectory);
  assert.deepEqual(snapshot.data, { projects: [{ projectId: PROJECT, name: "Display name 0",
    mirrorPath: f.mirrors.get(PROJECT), lastSuccessfulSyncAt: SYNC, lastSuccessfulSyncStatus: "recorded", availability: available }] });
  await snapshot.assertCurrent();
});

test("multiple registered projects retain duplicate names, exclude leftover mirrors, and sort by exact ID", async (t) => {
  const f = await fixture(t, [PROJECT, OTHER]);
  await f.changeSettings((settings) => { for (const project of settings.projects) project.displayTitle = "Shared display name"; });
  await fs.mkdir(path.join(f.main, "unregistered"));
  const snapshot = await f.list();
  assert.deepEqual(snapshot.data.projects.map((project) => project.projectId), [OTHER, PROJECT]);
  assert.deepEqual(snapshot.data.projects.map((project) => project.name), ["Shared display name", "Shared display name"]);
  assert.equal(row(snapshot, OTHER).mirrorPath, f.mirrors.get(OTHER));
});

test("ordinal ordering uses Unicode code points, preserves case and registry order, and probes sequentially", async () => {
  const ids = ["😀", "z", "\uE000", "A", PROJECT], storage = stub(ids), calls = [];
  let active = 0;
  storage.readManifest = async (id) => {
    assert.equal(active++, 0); calls.push(id); await new Promise((resolve) => setImmediate(resolve));
    active--; return storage.snapshot(id);
  };
  const service = catalog(storage), first = await service.listProjects(), second = await service.listProjects();
  const expected = ["A", PROJECT, "z", "\uE000", "😀"];
  assert.deepEqual(first.data.projects.map((project) => project.projectId), expected);
  assert.deepEqual(calls, [...expected, ...expected]);
  assert.equal(JSON.stringify(first.data), JSON.stringify(second.data));
  assert.deepEqual(storage.anchor.settings.projects.map((project) => project.rootPageId), ids);
});

test("empty registry returns an immutable known empty payload without probing a project", async (t) => {
  const f = await fixture(t, []);
  await f.changeSettings((settings) => { settings.mainFolder = null; });
  await fs.writeFile(path.join(f.stateDirectory, "storage-migration.json"), "must not read");
  const before = await inventory(f.root), base = f.store();
  const snapshot = await catalog({ readSettings: base.readSettings, readManifest: () => assert.fail("No project probe expected") }).listProjects();
  assert.deepEqual(snapshot.data, { projects: [] });
  await snapshot.assertCurrent(); assert.deepEqual(await inventory(f.root), before);
});

test("separate calls refresh registered names and folders while retaining stable identity", async (t) => {
  const f = await fixture(t), service = catalog(f.store()), first = await service.listProjects();
  const moved = path.join(f.main, "renamed");
  await fs.rename(f.mirrors.get(PROJECT), moved);
  await f.changeSettings((settings) => { settings.projects[0].displayTitle = "Renamed"; settings.projects[0].relativeMirrorFolder = "renamed"; });
  const next = row(await service.listProjects());
  assert.equal(next.projectId, row(first).projectId); assert.equal(next.name, "Renamed"); assert.equal(next.mirrorPath, moved);
  await assert.rejects(first.assertCurrent(), { code: "SNAPSHOT_CHANGED", retryable: true });
});

for (const kind of ["legacy", "omitted", "null", "empty-manifest"]) test(`missing timestamp (${kind}) means not_recorded, with no never-synced inference`, async (t) => {
  const f = await fixture(t);
  await f.changeManifest((manifest) => {
    if (kind !== "legacy") {
      const state = projectState(null); if (kind === "omitted") delete state.lastSuccessfulSyncAt;
      manifest.projects = [state];
    }
    if (kind === "empty-manifest") manifest.pages = [];
  });
  const project = row(await f.list());
  assert.equal(project.lastSuccessfulSyncAt, null); assert.equal(project.lastSuccessfulSyncStatus, "not_recorded");
  assert.deepEqual(project.availability, available); assert.equal(project.mirrorPath, f.mirrors.get(PROJECT));
});

for (const value of ["PRIVATE_BAD_DATE\nsecret", "2026-02-30T00:00:00.000Z", "2026-10-29", "2026-10-29T12:30:00Z",
  "2026-10-29T14:30:00.000+02:00"]) test(`noncanonical timestamp is explicit invalid metadata (${JSON.stringify(value)})`, async (t) => {
  const f = await fixture(t);
  await f.changeManifest((manifest) => { manifest.projects = [projectState(value)]; });
  const snapshot = await f.list(), project = row(snapshot);
  assert.equal(project.lastSuccessfulSyncAt, null); assert.equal(project.lastSuccessfulSyncStatus, "invalid");
  assert.equal(project.mirrorPath, f.mirrors.get(PROJECT)); assert.deepEqual(project.availability, available);
  assert.ok(!JSON.stringify(snapshot.data).includes(value));
});

for (const value of ["", 42]) test(`structurally corrupt timestamp ${JSON.stringify(value)} rejects all manifest enrichment`, async (t) => {
  const f = await fixture(t);
  await f.changeManifest((manifest) => { manifest.projects = [projectState(value)]; });
  const project = row(await f.list());
  assert.equal(project.availability.status, "invalid"); assert.equal(project.availability.code, "INVALID_MANIFEST");
  assert.equal(project.mirrorPath, null); assert.equal(project.lastSuccessfulSyncStatus, "unavailable");
});

test("missing manifest retains registration and healthy peers, with no state creation", async (t) => {
  const f = await fixture(t, [PROJECT, OTHER]);
  await fs.rm(path.dirname(f.manifestPath()), { recursive: true });
  const before = await inventory(f.root), snapshot = await f.list(), project = row(snapshot);
  assert.deepEqual(project.availability, { status: "missing_manifest", code: "MANIFEST_NOT_FOUND", retryable: true });
  assert.equal(project.mirrorPath, null); assert.equal(project.lastSuccessfulSyncAt, null);
  assert.equal(project.lastSuccessfulSyncStatus, "unavailable"); assert.deepEqual(row(snapshot, OTHER).availability, available);
  assert.deepEqual(await inventory(f.root), before);
});

for (const kind of ["json", "schema", "project", "identity"]) test(`corrupt manifest ${kind} has an invalid row without partial paths`, async (t) => {
  const f = await fixture(t);
  if (kind === "json") await fs.writeFile(f.manifestPath(), "{ PRIVATE_JSON");
  else await f.changeManifest((manifest) => {
    if (kind === "schema") manifest.version = 999;
    if (kind === "project") manifest.pages[0].projectId = OTHER;
    if (kind === "identity") { manifest.pages[0].pageId = "../private"; delete manifest.pages[0].sourceMap; }
  });
  const project = row(await f.list());
  assert.equal(project.availability.status, "invalid"); assert.equal(project.mirrorPath, null);
  assert.equal(project.lastSuccessfulSyncStatus, "unavailable");
});

for (const kind of ["main", "mirror", "inspection"]) test(`unavailable ${kind} remains a broad unavailable observation`, async (t) => {
  const f = await fixture(t);
  let options;
  if (kind === "main") await fs.rm(f.main, { recursive: true });
  if (kind === "mirror") await fs.rm(f.mirrors.get(PROJECT), { recursive: true });
  if (kind === "inspection") options = { safeFilesystemFactory(root) {
    if (root === f.stateDirectory) return nativeFilesystem(root);
    throw new Error("PRIVATE_OS_FAILURE");
  } };
  const project = row(await f.list(options));
  assert.deepEqual(project.availability, { status: "unavailable",
    code: kind === "inspection" ? "INSPECTION_UNAVAILABLE" : "ROOT_UNAVAILABLE", retryable: false });
  assert.equal(project.mirrorPath, null); assert.equal(project.lastSuccessfulSyncStatus, "unavailable");
});

test("unconfigured registered project has a distinct diagnostic", async (t) => {
  const f = await fixture(t); await f.changeSettings((settings) => { settings.mainFolder = null; });
  assert.deepEqual(row(await f.list()).availability, { status: "not_configured", code: "STORAGE_NOT_CONFIGURED", retryable: false });
});

test("missing managed file is incomplete with verified directory and committed timestamp", async (t) => {
  const f = await fixture(t); await f.changeManifest((manifest) => { manifest.projects = [projectState()]; });
  await fs.unlink(path.join(f.mirrors.get(PROJECT), "Child.md"));
  const project = row(await f.list());
  assert.deepEqual(project.availability, { status: "incomplete", code: "MANAGED_FILES_MISSING", retryable: true });
  assert.equal(project.mirrorPath, f.mirrors.get(PROJECT)); assert.equal(project.lastSuccessfulSyncAt, SYNC);
});

for (const kind of ["main-symlink", "mirror-symlink", "parent-symlink", "page-symlink", "page-hardlink"]) test(`unsafe ${kind} exposes no mirror path`, async (t) => {
  const f = await fixture(t);
  const target = kind === "main-symlink" ? f.main : kind === "mirror-symlink" ? f.mirrors.get(PROJECT)
    : kind === "parent-symlink" ? path.dirname(f.mirrors.get(PROJECT)) : path.join(f.mirrors.get(PROJECT), "Child.md");
  if (kind === "page-hardlink") await fs.link(target, path.join(f.root, "hardlink"));
  else { await fs.rename(target, `${target}.original`); await fs.symlink(`${target}.original`, target); }
  const project = row(await f.list());
  assert.equal(project.availability.status, "unsafe"); assert.equal(project.mirrorPath, null);
  assert.equal(project.lastSuccessfulSyncAt, null);
});

for (const folder of ["../escape", "/absolute", "nested//project", ".DOCNEST/project"]) test(`unsafe configured folder ${JSON.stringify(folder)} is a fatal registry failure`, async (t) => {
  const f = await fixture(t); await f.changeSettings((settings) => { settings.projects[0].relativeMirrorFolder = folder; });
  await assert.rejects(f.list(), (error) => ["INVALID_SETTINGS", "INVALID_PATH"].includes(error.code));
});

test("pending and corrupt migration stay visible without inspecting alternative roots or recovering", async (t) => {
  const f = await fixture(t), migrationPath = path.join(f.stateDirectory, "storage-migration.json");
  const destination = path.join(f.root, "destination"); await fs.mkdir(destination);
  const original = await fs.stat(f.main), next = await fs.stat(destination);
  await fs.writeFile(migrationPath, JSON.stringify({ schemaVersion: 1, migration: { operation: "move_existing_mirrors",
    originalRoot: f.main, destinationRoot: destination, originalIdentity: { dev: original.dev, ino: original.ino },
    destinationIdentity: { dev: next.dev, ino: next.ino }, projects: [], phase: "intent" } }));
  const options = { safeFilesystemFactory(root) { assert.equal(root, f.stateDirectory); return nativeFilesystem(root); } };
  const before = await inventory(f.root);
  assert.deepEqual(row(await f.list(options)).availability, { status: "migration_pending", code: "MIGRATION_PENDING", retryable: true });
  assert.deepEqual(await inventory(f.root), before);
  await fs.writeFile(migrationPath, "PRIVATE_CORRUPT_MIGRATION");
  assert.deepEqual(row(await f.list(options)).availability, { status: "invalid", code: "INVALID_MIGRATION", retryable: false });
});

test("explicit profiles with identical IDs stay isolated; absent selected settings never fall back", async (t) => {
  const first = await fixture(t), second = await fixture(t);
  await second.changeSettings((settings) => { settings.projects[0].displayTitle = "QA selected"; });
  assert.equal(row(await first.list()).name, "Display name 0");
  const selected = row(await second.list()); assert.equal(selected.name, "QA selected");
  assert.equal(selected.mirrorPath, second.mirrors.get(PROJECT));
  await fs.unlink(second.settingsPath);
  const before = await inventory(first.root);
  await assert.rejects(second.list(), { code: "SETTINGS_NOT_FOUND" });
  await assert.rejects(second.list({ stateDirectory: path.join(second.root, "missing") }), { code: "ROOT_UNAVAILABLE" });
  assert.deepEqual(await inventory(first.root), before);
});

for (const kind of ["json", "credential", "alias-collision", "symlink"]) test(`invalid selected registry ${kind} fails, rather than appearing empty`, async (t) => {
  const f = await fixture(t);
  if (kind === "json") await fs.writeFile(f.settingsPath, "PRIVATE_INVALID_SETTINGS");
  else if (kind === "symlink") { await fs.rename(f.settingsPath, `${f.settingsPath}.original`); await fs.symlink(`${f.settingsPath}.original`, f.settingsPath); }
  else await f.changeSettings((settings) => {
    if (kind === "credential") settings.connection.token = "PRIVATE_TOKEN";
    else settings.projects.push({ ...settings.projects[0], rootPageId: PROJECT.replace(/-/g, "").toLowerCase(), relativeMirrorFolder: "other" });
  });
  await assert.rejects(f.list(), (error) => {
    assert.ok(["INVALID_SETTINGS", "INVALID_IDENTITY", "UNSAFE_PATH"].includes(error.code));
    assert.doesNotMatch(error.message, /PRIVATE_/); return true;
  });
});

for (const mutation of ["rename", "add", "remove"]) test(`registry ${mutation} between project probes fails the whole catalog`, async (t) => {
  const f = await fixture(t, [OTHER, PROJECT]), base = f.store(); let calls = 0;
  const storage = { readSettings: base.readSettings, async readManifest(id) {
    if (++calls === 2) await f.changeSettings((settings) => {
      if (mutation === "rename") settings.projects[1].displayTitle = "Changed registry";
      if (mutation === "remove") settings.projects = settings.projects.filter((project) => project.rootPageId !== id);
      if (mutation === "add") settings.projects.push({ ...settings.projects[0], rootPageId: "new-id", relativeMirrorFolder: "new" });
    });
    return base.readManifest(id);
  } };
  await assert.rejects(catalog(storage).listProjects(), { code: "SNAPSHOT_CHANGED", retryable: true });
  assert.equal(calls, 2);
});

test("a project-local error cannot hide a changed anchor", async (t) => {
  const f = await fixture(t), base = f.store();
  await fs.unlink(f.manifestPath());
  await assert.rejects(catalog({ readSettings: base.readSettings, async readManifest(id) {
    await f.changeSettings((settings) => { settings.projects[0].displayTitle = "Changed"; });
    return base.readManifest(id);
  } }).listProjects(), { code: "SNAPSHOT_CHANGED", retryable: true });
});

for (const kind of ["manifest", "mirror"]) test(`earlier healthy ${kind} changing during a later probe invalidates collected paths`, async (t) => {
  const f = await fixture(t, [OTHER, PROJECT]), base = f.store(); let calls = 0;
  await assert.rejects(catalog({ readSettings: base.readSettings, async readManifest(id) {
    if (++calls === 2) {
      if (kind === "manifest") await f.changeManifest((manifest) => { manifest.pages = []; }, OTHER);
      else await fs.rename(f.mirrors.get(OTHER), `${f.mirrors.get(OTHER)}.moved`);
    }
    return base.readManifest(id);
  } }).listProjects(), { code: "SNAPSHOT_CHANGED", retryable: true });
});

test("returned aggregate guard detects later manifest and profile changes", async (t) => {
  const f = await fixture(t), service = catalog(f.store()), snapshot = await service.listProjects();
  await f.changeManifest((manifest) => { manifest.pages = []; });
  await assert.rejects(snapshot.assertCurrent(), { code: "SNAPSHOT_CHANGED", retryable: true });
  const next = await service.listProjects();
  await fs.rename(f.stateDirectory, `${f.stateDirectory}.original`); await fs.mkdir(f.stateDirectory);
  await assert.rejects(next.assertCurrent(), { code: "SNAPSHOT_CHANGED", retryable: true });
});

test("existing reader retries one manifest replacement; catalog adds no retry architecture", async (t) => {
  const f = await fixture(t); let inspections = 0;
  const snapshot = await f.list({ safeFilesystemFactory(root) {
    const native = nativeFilesystem(root);
    return { async inspectEntry(relative) {
      if (root === f.mirrors.get(PROJECT) && relative === ".docnest/manifest.json" && ++inspections === 3) {
        await f.changeManifest((manifest) => { manifest.projects = [projectState()]; });
      }
      return native.inspectEntry(relative);
    } };
  } });
  assert.equal(row(snapshot).lastSuccessfulSyncAt, SYNC); assert.ok(inspections > 3);
});

test("repeated manifest replacement fails after CLI-01A's bounded second attempt", async (t) => {
  const f = await fixture(t); let inspections = 0, reads = 0;
  const base = f.store({ safeFilesystemFactory(root) {
    const native = nativeFilesystem(root);
    return { async inspectEntry(relative) {
      if (root === f.mirrors.get(PROJECT) && relative === ".docnest/manifest.json" && ++inspections % 2 === 1) {
        await f.changeManifest((manifest) => { manifest.pages[0].ownershipId = `change-${inspections}`; });
      }
      return native.inspectEntry(relative);
    } };
  } });
  await assert.rejects(catalog({ readSettings: base.readSettings, readManifest(id) { reads++; return base.readManifest(id); } }).listProjects(),
    { code: "SNAPSHOT_CHANGED", retryable: true });
  assert.equal(reads, 1); assert.equal(inspections, 8);
});

test("aggregate guard checks anchor, every success, then anchor again, including after return", async () => {
  const storage = stub(["a", "b"]), calls = [];
  storage.anchor.assertCurrent = async () => { calls.push("anchor"); };
  storage.readManifest = async (id) => ({ ...storage.snapshot(id), assertCurrent: async () => { calls.push(id); } });
  const snapshot = await catalog(storage).listProjects();
  assert.deepEqual(calls, ["anchor", "a", "b", "anchor"]);
  calls.length = 0; await snapshot.assertCurrent(); assert.deepEqual(calls, ["anchor", "a", "b", "anchor"]);
});

for (const [code, status, retryable, Type] of [
  ["MANIFEST_NOT_FOUND", "missing_manifest", true, ReadOnlyProjectStorageError],
  ["STORAGE_NOT_CONFIGURED", "not_configured", false, ReadOnlyProjectStorageError],
  ["MIGRATION_PENDING", "migration_pending", true, ReadOnlyProjectStorageError],
  ["INVALID_MANIFEST", "invalid", false, ReadOnlyProjectStorageError],
  ["INVALID_IDENTITY", "invalid", false, ReadOnlyProjectStorageError],
  ["INVALID_MIGRATION", "invalid", false, ReadOnlyProjectStorageError],
  ["UNSAFE_PATH", "unsafe", false, ReadOnlyStorageError], ["INVALID_PATH", "unsafe", false, ReadOnlyStorageError],
  ["ROOT_UNAVAILABLE", "unavailable", false, ReadOnlyStorageError], ["READ_FAILED", "unavailable", true, ReadOnlyStorageError],
  ["INSPECTION_UNAVAILABLE", "unavailable", false, ReadOnlyStorageError], ["RESOURCE_LIMIT", "unavailable", false, ReadOnlyStorageError],
]) test(`allowlisted local ${code} preserves code/retryability and revalidates the anchor`, async () => {
  const storage = stub(); let guards = 0;
  storage.anchor.assertCurrent = async () => { guards++; };
  storage.readManifest = async () => { throw new Type(code, retryable); };
  const project = row(await catalog(storage).listProjects());
  assert.deepEqual(project.availability, { status, code, retryable });
  assert.equal(project.mirrorPath, null); assert.equal(project.lastSuccessfulSyncAt, null); assert.equal(guards, 3);
});

for (const code of ["INVALID_SETTINGS", "SETTINGS_NOT_FOUND", "PROJECT_NOT_FOUND", "SNAPSHOT_CHANGED"]) test(`later ${code} is fatal without retries or partial results`, async () => {
  const storage = stub(["a", "b"]); let calls = 0;
  storage.readManifest = async (id) => {
    if (++calls === 2) throw code === "SNAPSHOT_CHANGED" ? new ReadOnlyStorageError(code, true) : new ReadOnlyProjectStorageError(code);
    return storage.snapshot(id);
  };
  await assert.rejects(catalog(storage).listProjects(), { code: code === "PROJECT_NOT_FOUND" ? "SNAPSHOT_CHANGED" : code });
  assert.equal(calls, 2);
});

test("final revalidation failure is fatal even when it would have been a degradable probe error", async () => {
  const storage = stub();
  storage.readManifest = async (id) => ({ ...storage.snapshot(id), assertCurrent: async () => { throw new ReadOnlyStorageError("READ_FAILED"); } });
  await assert.rejects(catalog(storage).listProjects(), { code: "READ_FAILED" });
});

for (const kind of ["exception", "fake-code", "unknown-code", "bad-anchor", "bad-snapshot", "bad-profile", "bad-page", "bad-time"]) {
  test(`unexpected dependency result ${kind} fails with a constant sanitized internal error`, async () => {
    const storage = stub();
    if (kind === "bad-anchor") storage.readSettings = async () => ({ settings: "PRIVATE" });
    else storage.readManifest = async (id) => {
      if (kind === "exception") throw new Error("PRIVATE_EXCEPTION");
      if (kind === "fake-code") throw Object.assign(new Error("PRIVATE"), { code: "MANIFEST_NOT_FOUND" });
      if (kind === "unknown-code") throw new ReadOnlyStorageError("PRIVATE_UNKNOWN");
      if (kind === "bad-snapshot") return { private: "PRIVATE" };
      const result = storage.snapshot(id);
      if (kind === "bad-profile") result.stateDirectory = "/another-profile";
      if (kind === "bad-page") result.manifest.pages = [{ availability: "PRIVATE" }];
      if (kind === "bad-time") result.manifest.projectState = { lastSuccessfulSyncAt: 42 };
      return result;
    };
    await assert.rejects(catalog(storage).listProjects(), (error) => {
      assert.ok(error instanceof ProjectCatalogError); assert.equal(error.code, "PROJECT_CATALOG_FAILED");
      assert.equal(error.message, "The project catalog could not be read safely.");
      assert.equal(error.retryable, false); assert.equal(error.cause, undefined);
      assert.doesNotMatch(JSON.stringify(error) + error.stack, /PRIVATE/); return true;
    });
  });
}

test("factory validates its dependency and returns only frozen allowlisted domain data", async (t) => {
  for (const input of [undefined, {}, { storage: {} }, { storage: { readSettings() {} } }]) assert.throws(() => createProjectCatalog(input), TypeError);
  const f = await fixture(t), service = catalog(f.store()), snapshot = await service.listProjects();
  assert.deepEqual(Object.keys(service), ["listProjects"]);
  assert.deepEqual(Object.keys(snapshot), ["stateDirectory", "data", "assertCurrent"]);
  assert.deepEqual(Object.keys(row(snapshot)).sort(), ["availability", "lastSuccessfulSyncAt", "lastSuccessfulSyncStatus", "mirrorPath", "name", "projectId"]);
  for (const value of [service, snapshot, snapshot.data, snapshot.data.projects, row(snapshot), row(snapshot).availability]) assert.ok(Object.isFrozen(value));
  assert.throws(() => { row(snapshot).availability.status = "invented"; }, TypeError);
  assert.doesNotMatch(JSON.stringify(snapshot.data), /rootPageUrl|workspaceId|paused|generatedHash|settings|assertCurrent|sourceMap/);
});

test("production helper query is read-only, offline, metadata-only, and preserves read-only synthetic trees on success and failure", async (t) => {
  const f = await fixture(t), mirror = f.mirrors.get(PROJECT);
  for (const name of ["page-commit-intent.json", "page-commit.lock", "sync-run.lock"]) await fs.writeFile(path.join(mirror, ".docnest", name), "RECOVERY_LOCK_SENTINEL");
  await fs.writeFile(path.join(mirror, "Unmanaged.md"), "UNMANAGED_PRIVATE_BODY");
  await fs.writeFile(path.join(f.stateDirectory, "latest-runs.json"), "PRIVATE_HISTORY_SENTINEL");
  const directories = [f.stateDirectory, f.main, path.dirname(mirror), mirror, path.join(mirror, ".docnest")];
  for (const directory of directories) await fs.chmod(directory, 0o500);
  try {
    const before = await inventory(f.root);
    const script = `
      const assert = require('node:assert/strict');
      const Module = require('node:module'), cp = require('node:child_process');
      const fs = require('node:fs'), fsp = require('node:fs/promises');
      const originalLoad = Module._load, exec = cp.execFile, open = fsp.open;
      let inspections = 0, opens = 0;
      const violations = [];
      const forbidden = (message) => { violations.push(message); assert.fail(message); };
      Module._load = function(name, ...args) {
        if (/electron|credential|sync-project-storage|sync-runtime|sync-coordinator|notion-reader|latest-run-repository|node:(?:https?|net|tls)/.test(name)) forbidden('Forbidden import: ' + name);
        return originalLoad.call(this, name, ...args);
      };
      for (const target of [fs, fsp]) for (const name of ['writeFile','appendFile','mkdir','rm','rmdir','rename','unlink','chmod','chown','truncate','copyFile','link','symlink','createWriteStream']) {
        for (const method of [name, name + 'Sync']) if (typeof target[method] === 'function') target[method] = () => forbidden('Filesystem mutation: ' + method);
      }
      fsp.open = async (file, flags) => {
        assert.equal(flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_APPEND), 0);
        assert.ok(/(?:settings.json|storage-migration.json|manifest.json|Child.md)$/.test(file)); opens++;
        const handle = await open(file, flags);
        return new Proxy(handle, { get(target, key) {
          if (['write','writeFile','appendFile','truncate','chmod','chown'].includes(key)) return () => forbidden('Descriptor mutation');
          if (file.endsWith('.md') && ['read','readFile','readv','createReadStream'].includes(key)) return () => forbidden('Markdown body read');
          const value = Reflect.get(target, key, target); return typeof value === 'function' ? value.bind(target) : value;
        } });
      };
      cp.execFile = function(binary, args, ...rest) {
        assert.equal(binary, process.argv[2]); assert.equal(args[0], 'inspect'); inspections++;
        return exec.call(this, binary, args, ...rest);
      };
      globalThis.fetch = () => forbidden('Network request');
      (async () => {
        const { createProjectCatalog } = require(process.argv[3]);
        const { createReadOnlyProjectStorage } = require(process.argv[4]);
        const storage = createReadOnlyProjectStorage({ stateDirectory: process.argv[1], helperExecutable: process.argv[2] });
        const service = createProjectCatalog({ storage }), snapshot = await service.listProjects();
        await snapshot.assertCurrent(); assert.equal(snapshot.data.projects[0].availability.status, 'available', JSON.stringify({ data: snapshot.data, violations }));
        const missingHelper = createReadOnlyProjectStorage({ stateDirectory: process.argv[1], helperExecutable: process.argv[2] + '.absent' });
        await assert.rejects(createProjectCatalog({ storage: missingHelper }).listProjects(), { code: 'INSPECTION_UNAVAILABLE' });
        assert.ok(inspections > 0); assert.ok(opens > 0); assert.deepEqual(violations, []); console.log(JSON.stringify({ inspections, opens }));
      })().catch((error) => { console.error(error); process.exitCode = 1; });
    `;
    const result = await promisify(execFile)(process.execPath, ["-e", script, f.stateDirectory,
      nativeFilesystem(f.root).helperExecutable, path.resolve(__dirname, "../../packages/storage/src/project-catalog.cjs"),
      path.resolve(__dirname, "../../packages/storage/src/read-only-project-storage.cjs")], { shell: false });
    assert.equal(result.stderr, ""); assert.ok(JSON.parse(result.stdout).inspections > 0);
    assert.deepEqual(await inventory(f.root), before);
  } finally { for (const directory of directories) await fs.chmod(directory, 0o700); }
});
