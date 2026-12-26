/*
 * Purpose: Checks settings legacy compatibility behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { SettingsRepository, defaultSettings, validateSettings } = require("../../packages/storage/src/settings-repository.cjs");
const { seedSettingsFixture, fileInventory } = require("../helpers/legacy-settings-fixture.cjs");
const { createReadOnlyProjectStorage } = require("../../packages/storage/src/read-only-project-storage.cjs");
const { nativeFilesystem } = require("../helpers/native-storage.cjs");
async function temporary(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-legacy-settings-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test("fresh settings still load defaults without creating or resetting a profile", async t => {
  const root = await temporary(t);
  const repository = new SettingsRepository({ stateDirectory: path.join(root, "absent") });
  assert.deepEqual(await repository.load(), defaultSettings());
  assert.deepEqual(await fs.readdir(root), []);
});

for (const shape of ["canonical", "storageIdentity", "workspaceName", "both", "nullWorkspaceName"]) {
  test(`V1 settings ${shape} load without writing settings, projects, assets or Markdown`, async t => {
    const f = await seedSettingsFixture(await temporary(t));
    if (shape === "canonical" || shape === "workspaceName") delete f.settings.storageIdentity;
    if (shape === "canonical" || shape === "storageIdentity") delete f.settings.connection.workspaceName;
    if (shape === "nullWorkspaceName") f.settings.connection.workspaceName = null;
    await fs.writeFile(f.settingsPath, JSON.stringify(f.settings, null, 2) + "\n");
    const before = await fileInventory(f.root);
    const repository = new SettingsRepository({ stateDirectory: f.stateDirectory, fileSystem: {
      readFile: (...args) => fs.readFile(...args),
      mkdir() { assert.fail("loading must not create directories"); },
      writeFile() { assert.fail("loading must not migrate settings"); },
      rename() { assert.fail("loading must not replace settings"); },
      rm() { assert.fail("loading must not reset settings"); },
    } });
    assert.deepEqual(await repository.load(), f.canonical);
    assert.deepEqual(await repository.listProjects(), f.canonical.projects);
    assert.deepEqual(await repository.getProject(f.canonical.projects[0].rootPageId), f.canonical.projects[0]);
    assert.deepEqual(await fileInventory(f.root), before);
  });
}

test("legacy no-op mutation preserves original bytes; an explicit change writes the canonical schema atomically", async t => {
  const f = await seedSettingsFixture(await temporary(t));
  const original = await fs.readFile(f.settingsPath), mirrors = await fileInventory(f.mirror);
  const repository = new SettingsRepository({ stateDirectory: f.stateDirectory });
  await repository.setGlobalPause(true);
  assert.deepEqual(await fs.readFile(f.settingsPath), original);
  await repository.setStartAtLogin(true);
  assert.deepEqual(await repository.load(), { ...f.canonical, startAtLogin: true });
  assert.deepEqual(JSON.parse(await fs.readFile(f.settingsPath, "utf8")), { ...f.canonical, startAtLogin: true });
  assert.deepEqual(await fileInventory(f.mirror), mirrors);
  assert.deepEqual(await fs.readdir(f.stateDirectory), ["settings.json"]);
});

test("read compatibility does not permit legacy fields in new settings commands", async t => {
  const root = await temporary(t);
  const repository = new SettingsRepository({ stateDirectory: path.join(root, "absent") });
  await assert.rejects(repository.setConnectionMetadata({ ...defaultSettings().connection, workspaceName: "Legacy label" }), { code: "INVALID_CONNECTION_METADATA" });
  assert.throws(() => validateSettings({ ...defaultSettings(), storageIdentity: null }), { code: "INVALID_SETTINGS" });
  assert.deepEqual(await fs.readdir(root), []);
});

test("read-only queries accept legacy metadata without weakening byte-level snapshot guards", async t => {
  const f = await seedSettingsFixture(await temporary(t));
  const before = await fileInventory(f.root);
  const storage = createReadOnlyProjectStorage({ stateDirectory: f.stateDirectory, safeFilesystemFactory: nativeFilesystem });
  const snapshot = await storage.readSettings();
  assert.equal(snapshot.settings.projects[0].rootPageId, f.canonical.projects[0].rootPageId);
  assert.equal(snapshot.settings.mainFolder, f.canonical.mainFolder);
  await snapshot.assertCurrent();
  assert.deepEqual(await fileInventory(f.root), before);
  // Even an ignored label change invalidates the observed settings file.
  f.settings.connection.workspaceName = "Changed legacy label";
  await fs.writeFile(f.settingsPath, JSON.stringify(f.settings));
  await assert.rejects(snapshot.assertCurrent(), { code: "SNAPSHOT_CHANGED" });
});

for (const field of ["storageIdentity", "workspaceName", "unknownKey"]) test(`read-only queries still reject malformed ${field} without writes`, async t => {
  const f = await seedSettingsFixture(await temporary(t));
  if (field === "storageIdentity") f.settings.storageIdentity = {};
  else if (field === "workspaceName") f.settings.connection.workspaceName = [];
  else f.settings.connection.unknownKey = true;
  await fs.writeFile(f.settingsPath, JSON.stringify(f.settings));
  const before = await fileInventory(f.root);
  const storage = createReadOnlyProjectStorage({ stateDirectory: f.stateDirectory, safeFilesystemFactory: nativeFilesystem });
  await assert.rejects(storage.readSettings(), { code: "INVALID_SETTINGS" });
  assert.deepEqual(await fileInventory(f.root), before);
});

const malformed = [
  ["broken JSON", () => "{ broken", "MALFORMED_SETTINGS"],
  ["unsupported schema", s => { s.schemaVersion = 2; }, "UNSUPPORTED_SCHEMA_VERSION"],
  ["unknown root key", s => { s.unrecognized = true; }, "INVALID_SETTINGS"],
  ["non-null storage identity", s => { s.storageIdentity = { device: 1 }; }, "INVALID_SETTINGS"],
  ["missing global pause", s => { delete s.globallyPaused; }, "INVALID_SETTINGS"],
  ["invalid pause type", s => { s.globallyPaused = "true"; }, "INVALID_SETTINGS"],
  ["invalid mirror path", s => { s.mainFolder = "../unsafe"; }, "INVALID_SETTINGS"],
  ["unknown connection key", s => { s.connection.unrecognized = true; }, "INVALID_CONNECTION_METADATA"],
  ["object workspace name", s => { s.connection.workspaceName = {}; }, "INVALID_CONNECTION_METADATA"],
  ["missing workspace identity", s => { delete s.connection.workspaceId; }, "INVALID_CONNECTION_METADATA"],
  ["null connected workspace", s => { s.connection.workspaceId = null; }, "INVALID_CONNECTION_METADATA"],
  ["secret connection metadata", s => { s.connection.token = "synthetic-secret"; }, "SECRET_METADATA_REJECTED"],
  ["invalid project", s => { s.projects[0].paused = "true"; }, "INVALID_PROJECT"],
  ["duplicate projects", s => { s.projects.push({ ...s.projects[0] }); }, "DUPLICATE_PROJECT"],
];
for (const [name, change, code] of malformed) test(`legacy compatibility rejects ${name} without repairing or resetting files`, async t => {
  const f = await seedSettingsFixture(await temporary(t));
  const result = change(f.settings);
  await fs.writeFile(f.settingsPath, typeof result === "string" ? result : JSON.stringify(f.settings));
  const before = await fileInventory(f.root);
  const repository = new SettingsRepository({ stateDirectory: f.stateDirectory });
  await assert.rejects(repository.load(), { code });
  await assert.rejects(repository.setGlobalPause(false), { code });
  assert.deepEqual(await fileInventory(f.root), before);
});

test("a failed explicit settings replacement still preserves the original legacy document", async t => {
  const f = await seedSettingsFixture(await temporary(t));
  const before = await fileInventory(f.root);
  const repository = new SettingsRepository({ stateDirectory: f.stateDirectory, fileSystem: {
    ...fs, rename: async () => { throw new Error("Synthetic rename failure"); },
  } });
  await assert.rejects(repository.setStartAtLogin(true), { code: "SETTINGS_WRITE_FAILED" });
  assert.deepEqual(await fileInventory(f.root), before);
});
