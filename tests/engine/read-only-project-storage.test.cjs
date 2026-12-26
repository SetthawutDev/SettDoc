/*
 * Purpose: Checks read only project storage behavior with isolated fixtures and controlled external boundaries.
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
const { createReadOnlyProjectStorage } = require("../../packages/storage/src/read-only-project-storage.cjs");
const { SettingsRepository } = require("../../packages/storage/src/settings-repository.cjs");
const { nativeFilesystem, createCommitter } = require("../helpers/native-storage.cjs");
const { createPageCandidate } = require("../../packages/sync-core/src/page-candidate.cjs");
const { createSourceMap } = require("../../packages/sync-core/src/source-map.cjs");

const PROJECT = "11111111111111111111111111111111";
const CHILD = "22222222-2222-2222-2222-222222222222";
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "docnest-read-metadata-")));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const stateDirectory = path.join(root, "profile"), main = path.join(root, "mirrors"), mirror = path.join(main, "project");
  await fs.mkdir(mirror, { recursive: true });
  const repository = new SettingsRepository({ stateDirectory });
  await repository.setMainFolder(main);
  await repository.addProject({ rootPageId: PROJECT, rootPageUrl: `https://notion.so/${PROJECT}`,
    displayTitle: "Synthetic project", relativeMirrorFolder: "project", paused: false });
  const markdown = "# Authentication\n\nSynthetic documentation.\n";
  const candidate = createPageCandidate({ projectId: PROJECT, pageId: CHILD, targetRelativePath: "Child.md", markdown,
    sourceMap: createSourceMap({ notionPageId: CHILD, markdown, blocks: [] }) });
  const committed = await createCommitter().commit({ storageRoot: mirror, candidate });
  assert.equal(committed.status, "committed");
  const settingsPath = path.join(stateDirectory, "settings.json"), manifestPath = path.join(mirror, ".docnest/manifest.json");
  const store = (options = {}) => createReadOnlyProjectStorage({ stateDirectory, safeFilesystemFactory: nativeFilesystem, ...options });
  const changeSettings = async (update) => {
    const value = JSON.parse(await fs.readFile(settingsPath)); update(value); await fs.writeFile(settingsPath, JSON.stringify(value));
  };
  const changeManifest = async (update) => {
    const value = JSON.parse(await fs.readFile(manifestPath)); update(value); await fs.writeFile(manifestPath, JSON.stringify(value));
  };
  return { root, main, mirror, stateDirectory, settingsPath, manifestPath, repository, store, changeSettings, changeManifest };
}
async function inventory(root, relative = "") {
  const result = {};
  for (const name of (await fs.readdir(path.join(root, relative))).sort()) {
    const key = path.join(relative, name), absolute = path.join(root, key), stats = await fs.lstat(absolute, { bigint: true });
    result[key] = { mode: String(stats.mode), mtime: String(stats.mtimeNs),
      ...(stats.isFile() ? { hash: sha(await fs.readFile(absolute)) } : {}) };
    if (stats.isDirectory()) Object.assign(result, await inventory(root, key));
  }
  return result;
}
function changedReader(f, mutate, matching = (relative) => relative === ".docnest/manifest.json") {
  return f.store({ safeFilesystemFactory(root) {
    const native = nativeFilesystem(root);
    return { async inspectEntry(relative) {
      if (root === f.mirror && matching(relative)) await mutate();
      return native.inspectEntry(relative);
    } };
  } });
}

test("loads valid existing settings with only query-relevant fields", async (t) => {
  const f = await fixture(t), snapshot = await f.store().readSettings();
  assert.equal(snapshot.settings.projects[0].rootPageId, PROJECT);
  assert.equal(snapshot.settings.projects[0].displayTitle, "Synthetic project");
  assert.deepEqual(Object.keys(snapshot.settings).sort(), ["globallyPaused", "mainFolder", "projects", "schemaVersion"]);
  assert.equal(snapshot.settings.connection, undefined);
  assert.equal(snapshot.settings.projects[0].rootPageUrl, undefined);
  assert.equal(Object.isFrozen(snapshot.settings.projects[0]), true);
  await snapshot.assertCurrent();
});

test("reads metadata through production helper wiring without an injected inspector", async (t) => {
  const f = await fixture(t);
  const store = f.store({ safeFilesystemFactory: undefined, helperExecutable: nativeFilesystem(f.root).helperExecutable });
  assert.equal((await store.readManifest(PROJECT)).manifest.pages[0].availability, "available");
});

test("loads real committed metadata and validates current managed file paths without reading Markdown", async (t) => {
  const f = await fixture(t);
  let bodyReads = 0;
  const fileSystem = { ...fs, async open(name, flags) {
    const handle = await fs.open(name, flags);
    return new Proxy(handle, { get(target, method) {
      if (method === "read" && name.endsWith(".md")) return () => { bodyReads++; assert.fail("Foundation must not read Markdown content"); };
      const value = Reflect.get(target, method, target); return typeof value === "function" ? value.bind(target) : value;
    } });
  } };
  const snapshot = await f.store({ fileSystem }).readManifest(PROJECT);
  const page = snapshot.manifest.pages[0];
  assert.equal(page.pageId, CHILD); assert.equal(page.projectId, PROJECT);
  assert.equal(page.path, path.join(f.mirror, "Child.md")); assert.equal(page.availability, "available");
  assert.match(page.generatedHash, /^[a-f0-9]{64}$/);
  assert.equal(page.sourceMap, undefined); assert.equal(page.assets, undefined); assert.equal(page.conflict, undefined);
  assert.equal(page.content, undefined); assert.equal(snapshot.manifest.projectState, null);
  assert.equal(bodyReads, 0); await snapshot.assertCurrent();
});

test("supports project reconciliation metadata and preserves stored UUID forms", async (t) => {
  const f = await fixture(t);
  await f.changeManifest((value) => { value.projects = [{ projectId: PROJECT, rootPageId: PROJECT,
    authoritativeHierarchy: [{ pageId: PROJECT, parentPageId: null, title: "Root" }, { pageId: CHILD, parentPageId: PROJECT, title: "Child" }],
    content: [], lastSuccessfulSyncAt: "2026-10-01T00:00:00.000Z", lastHierarchyDiscovery: null,
    lastFullReconciliationAt: null, fullReconciliationGeneration: 1 }]; });
  const snapshot = await f.store().readManifest("11111111-1111-1111-1111-111111111111");
  assert.equal(snapshot.project.rootPageId, PROJECT);
  assert.equal(snapshot.manifest.projectState.authoritativeHierarchy[1].pageId, CHILD);
  assert.equal(snapshot.manifest.projectState.lastSuccessfulSyncAt, "2026-10-01T00:00:00.000Z");
});

test("retains valid opaque identities in supported older storage fixtures", async (t) => {
  const f = await fixture(t);
  await f.changeSettings((value) => { value.projects[0].rootPageId = "synthetic-project"; });
  await f.changeManifest((value) => {
    value.pages[0].projectId = "synthetic-project"; value.pages[0].pageId = "synthetic-page";
    delete value.pages[0].sourceMap;
  });
  const snapshot = await f.store().readManifest("synthetic-project");
  assert.equal(snapshot.manifest.pages[0].pageId, "synthetic-page");
});

test("missing explicit profile/settings are errors and never create defaults", async (t) => {
  const f = await fixture(t), absent = path.join(f.root, "absent-profile");
  await assert.rejects(f.store({ stateDirectory: absent }).readSettings(), { code: "ROOT_UNAVAILABLE" });
  await fs.unlink(f.settingsPath);
  await assert.rejects(f.store().readSettings(), { code: "SETTINGS_NOT_FOUND" });
  await assert.rejects(fs.access(absent), { code: "ENOENT" });
  await assert.rejects(fs.access(f.settingsPath), { code: "ENOENT" });
  assert.throws(() => createReadOnlyProjectStorage({}), TypeError);
});

for (const kind of ["json", "schema", "credential"]) test(`rejects ${kind} settings without exposing their contents`, async (t) => {
  const f = await fixture(t);
  if (kind === "json") await fs.writeFile(f.settingsPath, "{ PRIVATE_TOKEN");
  else await f.changeSettings((value) => { if (kind === "schema") value.schemaVersion = 999; else value.connection.token = "PRIVATE_TOKEN"; });
  await assert.rejects(f.store().readSettings(), (error) => {
    assert.equal(error.code, "INVALID_SETTINGS"); assert.doesNotMatch(error.message, /PRIVATE_TOKEN/); assert.equal(error.cause, undefined); return true;
  });
});

test("rejects invalid UTF-8 settings and application JSON over the resource bound", async (t) => {
  const f = await fixture(t);
  await fs.writeFile(f.settingsPath, Buffer.from([0xff]));
  await assert.rejects(f.store().readSettings(), { code: "INVALID_SETTINGS" });
  await fs.writeFile(f.settingsPath, Buffer.alloc(4 * 1024 * 1024 + 1, 32));
  await assert.rejects(f.store().readSettings(), { code: "RESOURCE_LIMIT" });
});

test("missing manifests are explicit and do not create .docnest state", async (t) => {
  const f = await fixture(t);
  await fs.rm(path.join(f.mirror, ".docnest"), { recursive: true });
  const before = await inventory(f.root);
  await assert.rejects(f.store().readManifest(PROJECT), { code: "MANIFEST_NOT_FOUND", retryable: true });
  assert.deepEqual(await inventory(f.root), before);
});

for (const kind of ["json", "schema", "hash", "project"]) test(`rejects corrupt manifest ${kind}`, async (t) => {
  const f = await fixture(t);
  if (kind === "json") await fs.writeFile(f.manifestPath, "{ PRIVATE_DATA");
  else await f.changeManifest((value) => {
    if (kind === "schema") value.version = 999;
    if (kind === "hash") value.pages[0].generatedHash = "bad";
    if (kind === "project") value.pages[0].projectId = "unregistered-project";
  });
  await assert.rejects(f.store().readManifest(PROJECT), { code: "INVALID_MANIFEST" });
});

for (const id of ["", " ", "bad\nidentity", "../project", "bad\0identity"]) test(`rejects invalid project identity ${JSON.stringify(id)}`, async (t) => {
  const f = await fixture(t);
  await assert.rejects(f.store().readManifest(id), { code: "INVALID_IDENTITY" });
});

test("rejects invalid persisted page and project identities and UUID alias collisions", async (t) => {
  const f = await fixture(t);
  const original = await fs.readFile(f.manifestPath);
  for (const pageId of ["bad\npage", "../page", " "]) {
    await fs.writeFile(f.manifestPath, original);
    await f.changeManifest((value) => { value.pages[0].pageId = pageId; delete value.pages[0].sourceMap; });
    await assert.rejects(f.store().readManifest(PROJECT), { code: "INVALID_IDENTITY" });
  }
  await fs.writeFile(f.manifestPath, original);
  await f.changeManifest((value) => {
    const entry = { ...value.pages[0], pageId: CHILD.replace(/-/g, ""), targetRelativePath: "Other.md" };
    delete entry.sourceMap; value.pages.push(entry);
  });
  await assert.rejects(f.store().readManifest(PROJECT), { code: "INVALID_IDENTITY" });
  await f.changeSettings((value) => { value.projects.push({ ...value.projects[0], rootPageId: "11111111-1111-1111-1111-111111111111", relativeMirrorFolder: "other" }); });
  await assert.rejects(f.store().readSettings(), { code: "INVALID_IDENTITY" });
});

for (const target of ["../escape.md", "/outside.md", "folder/../Child.md", "folder//Child.md", "bad\\file.md", ".DOCNEST/archive.md", "asset.png"]) {
  test(`rejects unsafe or non-Markdown managed path ${JSON.stringify(target)}`, async (t) => {
    const f = await fixture(t);
    await f.changeManifest((value) => { value.pages[0].targetRelativePath = target; });
    await assert.rejects(f.store().readManifest(PROJECT), (error) => ["INVALID_PATH", "INVALID_MANIFEST"].includes(error.code));
  });
}

for (const kind of ["settings", "manifest", "page", "mirror", "main"]) test(`rejects symlinked ${kind}`, async (t) => {
  const f = await fixture(t);
  const target = { settings: f.settingsPath, manifest: f.manifestPath, page: path.join(f.mirror, "Child.md"), mirror: f.mirror, main: f.main }[kind];
  await fs.rename(target, `${target}.original`); await fs.symlink(`${target}.original`, target);
  await assert.rejects(kind === "settings" ? f.store().readSettings() : f.store().readManifest(PROJECT), { code: "UNSAFE_PATH" });
});

test("does not guess unregistered mirrors and never follows caller-provided project paths", async (t) => {
  const f = await fixture(t);
  await assert.rejects(f.store().readManifest("unregistered"), { code: "PROJECT_NOT_FOUND" });
  await f.changeSettings((value) => { value.projects[0].relativeMirrorFolder = "../outside"; });
  await assert.rejects(f.store().readManifest(PROJECT), (error) => ["INVALID_SETTINGS", "INVALID_PATH"].includes(error.code));
});

test("missing managed files return no usable path and revalidation detects their appearance", async (t) => {
  const f = await fixture(t);
  await fs.unlink(path.join(f.mirror, "Child.md"));
  const snapshot = await f.store().readManifest(PROJECT), page = snapshot.manifest.pages[0];
  assert.equal(page.availability, "missing"); assert.equal(page.path, null); assert.equal(page.fileIdentity, null);
  await fs.writeFile(path.join(f.mirror, "Child.md"), "appeared");
  await assert.rejects(snapshot.assertCurrent(), { code: "SNAPSHOT_CHANGED", retryable: true });
});

test("reads neither unmanaged files nor recovery artifacts and leaves locks and all data unchanged", async (t) => {
  const f = await fixture(t);
  await fs.writeFile(path.join(f.mirror, ".docnest/page-commit-intent.json"), "INVALID RECOVERY SENTINEL");
  await fs.writeFile(path.join(f.mirror, ".docnest/page-commit.lock"), "stale lock");
  await fs.writeFile(path.join(f.mirror, ".docnest/sync-run.lock"), "active lock");
  await fs.writeFile(path.join(f.mirror, "Unmanaged.md"), "must not be opened");
  const before = await inventory(f.root), opened = [];
  const writes = new Set(["writeFile", "mkdir", "rm", "rename", "chmod", "unlink", "appendFile"]);
  const fileSystem = new Proxy(fs, { get(target, name) {
    if (writes.has(name)) return () => assert.fail(`Unexpected mutation: ${name}`);
    if (name === "open") return (file, flags) => { opened.push(file); return fs.open(file, flags); };
    return target[name];
  } });
  await f.store({ fileSystem }).readSettings();
  await f.store({ fileSystem }).readManifest(PROJECT);
  assert.deepEqual(await inventory(f.root), before);
  assert.ok(opened.every((name) => !/Unmanaged|intent|lock/.test(name)));
});

test("operates on read-only settings and mirrors without write permission", async (t) => {
  const f = await fixture(t);
  const directories = [f.stateDirectory, f.main, f.mirror, path.join(f.mirror, ".docnest")];
  for (const directory of directories) await fs.chmod(directory, 0o500);
  try {
    const before = await inventory(f.root);
    await f.store().readManifest(PROJECT);
    assert.deepEqual(await inventory(f.root), before);
  } finally {
    for (const directory of directories) await fs.chmod(directory, 0o700);
  }
});

test("profiles remain isolated and an unavailable override never falls back", async (t) => {
  const production = await fixture(t), qa = await fixture(t);
  await qa.changeSettings((value) => { value.projects[0].displayTitle = "QA only"; });
  assert.equal((await qa.store().readSettings()).settings.projects[0].displayTitle, "QA only");
  assert.equal((await production.store().readSettings()).settings.projects[0].displayTitle, "Synthetic project");
  const qaSnapshot = await qa.store().readManifest(PROJECT);
  assert.ok(qaSnapshot.manifest.pages[0].path.startsWith(qa.mirror + path.sep));
  await fs.unlink(qa.settingsPath);
  await assert.rejects(qa.store().readSettings(), { code: "SETTINGS_NOT_FOUND" });
});

test("detects settings changes using snapshot revalidation", async (t) => {
  const f = await fixture(t), snapshot = await f.store().readSettings();
  await f.changeSettings((value) => { value.projects[0].displayTitle = "New title"; });
  await assert.rejects(snapshot.assertCurrent(), { code: "SNAPSHOT_CHANGED", retryable: true });
});

test("a settings replacement during reading retries once without returning the old registry", async (t) => {
  const f = await fixture(t);
  let count = 0, replaced = false;
  const store = f.store({ safeFilesystemFactory(root) {
    const native = nativeFilesystem(root);
    return { async inspectEntry(relative) {
      if (root === f.stateDirectory && relative === "settings.json" && ++count === 3) {
        replaced = true;
        const value = JSON.parse(await fs.readFile(f.settingsPath)); value.projects[0].displayTitle = "Replacement";
        const temporary = path.join(f.stateDirectory, "replacement.json");
        await fs.writeFile(temporary, JSON.stringify(value)); await fs.rename(temporary, f.settingsPath);
      }
      return native.inspectEntry(relative);
    } };
  } });
  assert.equal((await store.readSettings()).settings.projects[0].displayTitle, "Replacement");
  assert.equal(replaced, true);
});

test("a migration appearing during page inspection prevents a mixed snapshot", async (t) => {
  const f = await fixture(t);
  let changed = false;
  const store = changedReader(f, async () => {
    if (!changed) {
      changed = true;
      await fs.writeFile(path.join(f.stateDirectory, "storage-migration.json"), "incomplete migration intent");
    }
  }, (relative) => relative === "Child.md");
  await assert.rejects(store.readManifest(PROJECT), { code: "INVALID_MIGRATION" });
});

test("retries one changing manifest and returns only the new mapping", async (t) => {
  const f = await fixture(t);
  let inspections = 0, changed = false;
  const store = changedReader(f, async () => {
    inspections++;
    if (inspections === 3 && !changed) {
      changed = true;
      await fs.rename(path.join(f.mirror, "Child.md"), path.join(f.mirror, "Moved.md"));
      await f.changeManifest((value) => { value.pages[0].targetRelativePath = "Moved.md"; });
    }
  });
  const snapshot = await store.readManifest(PROJECT);
  assert.equal(changed, true);
  assert.equal(snapshot.manifest.pages[0].path, path.join(f.mirror, "Moved.md"));
});

test("repeated changing manifests fail retryably after two attempts", async (t) => {
  const f = await fixture(t);
  let inspections = 0;
  const store = changedReader(f, async () => {
    inspections++;
    if (inspections % 2 === 1) await f.changeManifest((value) => { value.pages[0].ownershipId = `generation-${inspections}`; });
  });
  await assert.rejects(store.readManifest(PROJECT), { code: "SNAPSHOT_CHANGED", retryable: true });
  assert.equal(inspections, 8);
});

test("pending/corrupt storage migration blocks mirror reads without recovery", async (t) => {
  const f = await fixture(t), destination = path.join(f.root, "destination");
  await fs.mkdir(destination);
  const sourceStat = await fs.stat(f.main), destinationStat = await fs.stat(destination);
  const migrationPath = path.join(f.stateDirectory, "storage-migration.json");
  await fs.writeFile(migrationPath, JSON.stringify({ schemaVersion: 1, migration: {
    operation: "move_existing_mirrors", originalRoot: f.main, destinationRoot: destination,
    originalIdentity: { dev: sourceStat.dev, ino: sourceStat.ino }, destinationIdentity: { dev: destinationStat.dev, ino: destinationStat.ino },
    projects: [], phase: "intent" } }));
  const before = await fs.readFile(migrationPath);
  await assert.rejects(f.store().readManifest(PROJECT), { code: "MIGRATION_PENDING", retryable: true });
  await f.store().readSettings();
  assert.deepEqual(await fs.readFile(migrationPath), before);
  await fs.writeFile(migrationPath, "corrupt migration");
  await assert.rejects(f.store().readManifest(PROJECT), { code: "INVALID_MIGRATION" });
});

test("migration appearing after a snapshot invalidates it", async (t) => {
  const f = await fixture(t), snapshot = await f.store().readManifest(PROJECT);
  await fs.writeFile(path.join(f.stateDirectory, "storage-migration.json"), JSON.stringify({ schemaVersion: 1, migration: null }));
  await assert.rejects(snapshot.assertCurrent(), { code: "SNAPSHOT_CHANGED", retryable: true });
});

test("module imports never initialize Electron, credentials, network, or recovery-capable loaders", async () => {
  const script = `
    const Module = require('node:module');
    const original = Module._load;
    Module._load = function(name, ...args) {
      if (/electron|credential|sync-project-storage|sync-runtime|sync-coordinator/.test(name)) throw new Error('Forbidden import');
      return original.call(this, name, ...args);
    };
    globalThis.fetch = () => { throw new Error('Network forbidden'); };
    require(${JSON.stringify(path.resolve(__dirname, "../../packages/storage/src/read-only-project-storage.cjs"))});
  `;
  await promisify(execFile)(process.execPath, ["-e", script], { shell: false });
});

test("snapshot Markdown capability resolves only its own identity entries and returns immutable verified strings", async (t) => {
  const f = await fixture(t), snapshot = await f.store().readManifest(PROJECT);
  const read = await snapshot.readManagedMarkdown(CHILD.replace(/-/g, ""));
  const original = await fs.readFile(path.join(f.mirror, "Child.md"));
  assert.equal(read.pageId, CHILD); assert.equal(read.path, path.join(f.mirror, "Child.md"));
  assert.equal(read.relativePath, "Child.md"); assert.equal(read.contentHash, sha(original));
  assert.deepEqual(Buffer.from(read.content), original); assert.equal(read.byteLength, original.length);
  assert.ok(Object.isFrozen(read)); assert.equal(read.bytes, undefined); assert.equal(read.identity, undefined);
  for (const id of ["../Unmanaged.md", "/absolute.md", { pageId: CHILD }, null]) {
    await assert.rejects(snapshot.readManagedMarkdown(id), { code: "INVALID_IDENTITY" });
  }
  await assert.rejects(snapshot.readManagedMarkdown("unlisted-page"), { code: "PAGE_NOT_FOUND" });
  await f.changeManifest((value) => { value.pages[0].pageId = "legacy-page"; delete value.pages[0].sourceMap; });
  const legacy = await f.store().readManifest(PROJECT);
  assert.equal((await legacy.readManagedMarkdown("legacy-page")).pageId, "legacy-page");
});

test("snapshot Markdown capability rejects same-byte replacement and stale mappings without refreshing", async (t) => {
  const f = await fixture(t), storage = f.store(), snapshot = await storage.readManifest(PROJECT);
  const name = path.join(f.mirror, "Child.md"), bytes = await fs.readFile(name);
  await fs.writeFile(`${name}.next`, bytes); await fs.rename(`${name}.next`, name);
  await assert.rejects(snapshot.readManagedMarkdown(CHILD), { code: "SNAPSHOT_CHANGED", retryable: true });
  const current = await storage.readManifest(PROJECT);
  await f.changeManifest((value) => { value.pages[0].targetRelativePath = "Moved.md"; });
  await assert.rejects(current.readManagedMarkdown(CHILD), { code: "SNAPSHOT_CHANGED" });
});

test("snapshot Markdown capability distinguishes missing, mismatched, and invalid UTF-8 content", async (t) => {
  const f = await fixture(t), name = path.join(f.mirror, "Child.md");
  await fs.unlink(name);
  await assert.rejects((await f.store().readManifest(PROJECT)).readManagedMarkdown(CHILD), { code: "MANAGED_FILE_MISSING", retryable: true });
  await fs.writeFile(name, "local edit");
  await assert.rejects((await f.store().readManifest(PROJECT)).readManagedMarkdown(CHILD), { code: "CONTENT_MISMATCH", retryable: false });
  const invalid = Buffer.from([0xff]); await fs.writeFile(name, invalid);
  await f.changeManifest((value) => { value.pages[0].generatedHash = sha(invalid); delete value.pages[0].sourceMap; });
  await assert.rejects((await f.store().readManifest(PROJECT)).readManagedMarkdown(CHILD), { code: "INVALID_MARKDOWN", retryable: false });
});

test("snapshot Markdown capability enforces the fixed 16 MiB bound without reading/truncating oversized bodies", async (t) => {
  const { MARKDOWN_LIMIT } = require("../../packages/storage/src/read-only-project-storage.cjs");
  assert.equal(MARKDOWN_LIMIT, 16 * 1024 * 1024);
  const f = await fixture(t), name = path.join(f.mirror, "Child.md");
  await fs.truncate(name, MARKDOWN_LIMIT + 1);
  let bodyReads = 0;
  const fileSystem = { ...fs, async open(file, flags) {
    const handle = await fs.open(file, flags);
    return new Proxy(handle, { get(target, method) {
      if (method === "read" && file.endsWith(".md")) return () => { bodyReads++; assert.fail("Oversized body was read"); };
      const value = Reflect.get(target, method, target); return typeof value === "function" ? value.bind(target) : value;
    } });
  } };
  const snapshot = await f.store({ fileSystem }).readManifest(PROJECT);
  await assert.rejects(snapshot.readManagedMarkdown(CHILD), { code: "RESOURCE_LIMIT" });
  assert.equal(bodyReads, 0);
});

test("snapshot guards take precedence over a stable-looking content mismatch", async (t) => {
  const f = await fixture(t), name = path.join(f.mirror, "Child.md");
  await fs.writeFile(name, "local edit");
  let read = false;
  const fileSystem = { ...fs, async open(file, flags) {
    const handle = await fs.open(file, flags);
    return new Proxy(handle, { get(target, method) {
      if (method === "read" && file.endsWith(".md")) return async (...args) => {
        const result = await target.read(...args);
        if (!read) { read = true; await f.changeSettings((value) => { value.startAtLogin = !value.startAtLogin; }); }
        return result;
      };
      const value = Reflect.get(target, method, target); return typeof value === "function" ? value.bind(target) : value;
    } });
  } };
  const snapshot = await f.store({ fileSystem }).readManifest(PROJECT);
  await assert.rejects(snapshot.readManagedMarkdown(CHILD), { code: "SNAPSHOT_CHANGED", retryable: true });
  assert.ok(read);
});

test("snapshot sequential scan amortizes metadata guards, preserves ordering and never overlaps bodies", async (t) => {
  const f = await fixture(t), entries = [];
  for (const id of ["z", "b", "a", "c", "y", "d", "x", "e", "w", "f"]) {
    const text = `# ${id}\nbody`, targetRelativePath = `${id}.md`;
    await fs.writeFile(path.join(f.mirror, targetRelativePath), text);
    entries.push({ projectId: PROJECT, pageId: id, targetRelativePath, generatedHash: sha(text) });
  }
  await f.changeManifest((m) => { m.pages = entries; });
  let manifestReads = 0, active = 0, peak = 0, bodies = 0;
  const fileSystem = { ...fs, async open(file, flags) {
    const handle = await fs.open(file, flags);
    if (file === f.manifestPath) manifestReads++;
    const body = file.endsWith(".md");
    let didRead = false;
    if (body) { active++; peak = Math.max(peak, active); }
    return new Proxy(handle, { get(target, method) {
      if (method === "read" && body) return (...args) => {
        if (!didRead) { bodies++; didRead = true; }
        return target.read(...args);
      };
      if (method === "close") return async () => { try { await target.close(); } finally { if (body) active--; } };
      const value = Reflect.get(target, method, target); return typeof value === "function" ? value.bind(target) : value;
    } });
  } };
  const snapshot = await f.store({ fileSystem }).readManifest(PROJECT);
  manifestReads = 0;
  const seen = [];
  await snapshot.scanManagedMarkdown({ beforeRead: () => true,
    async onRead(entry, read) { seen.push(entry.pageId); assert.equal(read.content, `# ${entry.pageId}\nbody`); },
    onError(error) { assert.fail(String(error)); } });
  assert.deepEqual(seen, [...seen].sort()); assert.equal(seen.length, entries.length);
  assert.equal(manifestReads, 4); // Two full guards, independent of page count.
  assert.equal(bodies, entries.length); assert.equal(active, 0); assert.equal(peak, 1);
});

for (const stage of ["beforeRead", "onRead", "onError"]) {
  test(`snapshot scan revalidates on ${stage} failure and changed scope takes precedence`, async (t) => {
    const f = await fixture(t);
    if (stage === "onError") await fs.writeFile(path.join(f.mirror, "Child.md"), "hash mismatch");
    const snapshot = await f.store().readManifest(PROJECT);
    const callbacks = { beforeRead: () => true, onRead() {}, onError() {} };
    callbacks[stage] = async () => {
      await f.changeSettings((s) => { s.startAtLogin = !s.startAtLogin; });
      throw new Error("callback failure");
    };
    await assert.rejects(snapshot.scanManagedMarkdown(callbacks), { code: "SNAPSHOT_CHANGED" });
  });
}

test("snapshot scan rejects changes before reading and cannot refresh its original evidence", async (t) => {
  const f = await fixture(t), snapshot = await f.store().readManifest(PROJECT);
  await f.changeManifest((m) => { m.pages = []; });
  let visited = false;
  await assert.rejects(snapshot.scanManagedMarkdown({ beforeRead() { visited = true; }, onRead() {}, onError() {} }), { code: "SNAPSHOT_CHANGED" });
  assert.equal(visited, false);
});
