/*
 * Purpose: Checks settings project registry behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const {
  SETTINGS_FILE,
  SettingsRepository,
} = require("../../packages/storage/src/settings-repository.cjs");
const {
  SettingsPauseStateProvider,
} = require("../../packages/storage/src/settings-pause-state-provider.cjs");
const {
  SyncScheduler,
} = require("../../packages/sync-core/src/sync-scheduler.cjs");

async function temporaryState(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-settings-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return {
    root,
    stateDirectory: path.join(root, "state"),
    settingsPath: path.join(root, "state", SETTINGS_FILE),
  };
}

function project(rootPageId = "root-page-1", overrides = {}) {
  return {
    rootPageId,
    rootPageUrl: `https://www.notion.so/${rootPageId}`,
    displayTitle: `Project ${rootPageId}`,
    relativeMirrorFolder: `Projects/${rootPageId}`,
    paused: false,
    ...overrides,
  };
}

function expectedDefaults() {
  return {
    schemaVersion: 1,
    mainFolder: null,
    startAtLogin: false,
    globallyPaused: false,
    connection: {
      status: "disconnected",
      workspaceId: null,
    },
    projects: [],
  };
}

async function exists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

async function persisted(settingsPath) {
  return JSON.parse(await fs.readFile(settingsPath, "utf8"));
}

function schedulerWith(provider, rootPageId, calls) {
  return new SyncScheduler({
    syncRunner: {
      async run(input) {
        calls.push(input);
        return { outcome: "success", removalCandidates: [] };
      },
    },
    projectProvider: {
      async listProjects() {
        return [{
          projectId: rootPageId,
          rootPageId,
          storageRoot: `/synthetic/${rootPageId}`,
        }];
      },
      async getCommittedState() { return {}; },
    },
    pauseStateProvider: provider,
    removalExecutor: { async applyRemovalCandidate() { throw new Error("not expected"); } },
    clock: { now: () => Date.parse("2026-09-25T00:00:00.000Z") },
    timer: {
      setInterval() { return 1; },
      clearInterval() {},
    },
  });
}

test("missing settings.json returns deterministic defaults without creating state", async (t) => {
  const state = await temporaryState(t);
  const repository = new SettingsRepository({ stateDirectory: state.stateDirectory });

  assert.deepEqual(await repository.load(), expectedDefaults());
  assert.equal(await exists(state.settingsPath), false);
  assert.equal(await exists(state.stateDirectory), false);
});

test("the first real mutation creates settings.json but a no-op default write does not", async (t) => {
  const state = await temporaryState(t);
  const repository = new SettingsRepository({ stateDirectory: state.stateDirectory });

  await repository.setGlobalPause(false);
  assert.equal(await exists(state.settingsPath), false);

  await repository.setGlobalPause(true);
  assert.equal(await exists(state.settingsPath), true);
  assert.equal((await persisted(state.settingsPath)).globallyPaused, true);
});

test("complete settings persist and reload through repository reconstruction", async (t) => {
  const state = await temporaryState(t);
  const first = new SettingsRepository({ stateDirectory: state.stateDirectory });
  const mainFolder = path.join(state.root, "external-mirror");
  await first.setMainFolder(mainFolder);
  await first.setStartAtLogin(true);
  await first.setConnectionMetadata({ status: "connected", workspaceId: "workspace-opaque-1" });
  await first.addProject(project());

  const second = new SettingsRepository({ stateDirectory: state.stateDirectory });
  assert.deepEqual(await second.load(), {
    schemaVersion: 1,
    mainFolder,
    startAtLogin: true,
    globallyPaused: false,
    connection: { status: "connected", workspaceId: "workspace-opaque-1" },
    projects: [project()],
  });
});

test("global and project pause survive repository reconstruction", async (t) => {
  const state = await temporaryState(t);
  const first = new SettingsRepository({ stateDirectory: state.stateDirectory });
  await first.addProject(project());
  await first.setGlobalPause(true);
  await first.setProjectPause("root-page-1", true);

  const reconstructed = new SettingsRepository({ stateDirectory: state.stateDirectory });
  const settings = await reconstructed.load();
  assert.equal(settings.globallyPaused, true);
  assert.equal(settings.projects[0].paused, true);
});

test("the Scheduler reads persisted global pause through the settings adapter", async (t) => {
  const state = await temporaryState(t);
  const repository = new SettingsRepository({ stateDirectory: state.stateDirectory });
  await repository.addProject(project());
  await repository.setGlobalPause(true);
  const reconstructed = new SettingsRepository({ stateDirectory: state.stateDirectory });
  const calls = [];
  const scheduler = schedulerWith(
    new SettingsPauseStateProvider(reconstructed),
    "root-page-1",
    calls,
  );

  await scheduler.evaluate();
  await scheduler.whenIdle();
  assert.equal(calls.length, 0);
  assert.equal(scheduler.getState().globalAutomaticPaused, true);
});

test("the Scheduler reads persisted project pause through the settings adapter", async (t) => {
  const state = await temporaryState(t);
  const repository = new SettingsRepository({ stateDirectory: state.stateDirectory });
  await repository.addProject(project("root-page-1", { paused: true }));
  const calls = [];
  const scheduler = schedulerWith(
    new SettingsPauseStateProvider(
      new SettingsRepository({ stateDirectory: state.stateDirectory }),
    ),
    "root-page-1",
    calls,
  );

  await scheduler.evaluate();
  await scheduler.whenIdle();
  assert.equal(calls.length, 0);
  assert.equal(scheduler.getProjectState("root-page-1").automaticPaused, true);
});

test("Scheduler pause and resume mutations persist through reconstruction", async (t) => {
  const state = await temporaryState(t);
  const repository = new SettingsRepository({ stateDirectory: state.stateDirectory });
  await repository.addProject(project());
  const provider = new SettingsPauseStateProvider(repository);

  await provider.setGlobalAutomaticPaused(true);
  await provider.setProjectAutomaticPaused("root-page-1", true);
  let reconstructed = new SettingsPauseStateProvider(
    new SettingsRepository({ stateDirectory: state.stateDirectory }),
  );
  assert.equal(await reconstructed.getGlobalAutomaticPaused(), true);
  assert.equal(await reconstructed.getProjectAutomaticPaused("root-page-1"), true);

  await reconstructed.setProjectAutomaticPaused("root-page-1", false);
  await reconstructed.setGlobalAutomaticPaused(false);
  reconstructed = new SettingsPauseStateProvider(
    new SettingsRepository({ stateDirectory: state.stateDirectory }),
  );
  assert.equal(await reconstructed.getGlobalAutomaticPaused(), false);
  assert.equal(await reconstructed.getProjectAutomaticPaused("root-page-1"), false);
});

test("startAtLogin persists as preference data without a platform action", async (t) => {
  const state = await temporaryState(t);
  await new SettingsRepository({ stateDirectory: state.stateDirectory }).setStartAtLogin(true);

  assert.equal((await persisted(state.settingsPath)).startAtLogin, true);
  assert.equal(await exists(path.join(state.root, "Library", "LaunchAgents")), false);
});

test("mainFolder persists without creating the configured destination", async (t) => {
  const state = await temporaryState(t);
  const destination = path.join(state.root, "external", "DocNest");
  await new SettingsRepository({ stateDirectory: state.stateDirectory }).setMainFolder(destination);

  assert.equal((await persisted(state.settingsPath)).mainFolder, destination);
  assert.equal(await exists(destination), false);
});

test("projects can be listed, looked up, and persisted by rootPageId", async (t) => {
  const state = await temporaryState(t);
  const repository = new SettingsRepository({ stateDirectory: state.stateDirectory });
  await repository.addProject(project("root-a"));
  await repository.addProject(project("root-b"));

  assert.deepEqual((await repository.listProjects()).map((item) => item.rootPageId), [
    "root-a",
    "root-b",
  ]);
  assert.deepEqual(await repository.getProjectByRootPageId("root-b"), project("root-b"));
  assert.deepEqual(
    (await new SettingsRepository({ stateDirectory: state.stateDirectory }).listProjects())
      .map((item) => item.rootPageId),
    ["root-a", "root-b"],
  );
});

test("duplicate rootPageId registration is rejected without changing the registry", async (t) => {
  const state = await temporaryState(t);
  const repository = new SettingsRepository({ stateDirectory: state.stateDirectory });
  await repository.addProject(project());

  await assert.rejects(
    repository.addProject(project("root-page-1", { displayTitle: "Duplicate" })),
    (error) => error.code === "DUPLICATE_PROJECT" && error.projectId === "root-page-1",
  );
  assert.deepEqual(await repository.listProjects(), [project()]);
});

test("project metadata can change while rootPageId remains immutable", async (t) => {
  const state = await temporaryState(t);
  const repository = new SettingsRepository({ stateDirectory: state.stateDirectory });
  await repository.addProject(project());
  await repository.updateProject("root-page-1", {
    displayTitle: "Renamed",
    relativeMirrorFolder: "Renamed/Project",
  });

  assert.deepEqual(await repository.getProject("root-page-1"), project("root-page-1", {
    displayTitle: "Renamed",
    relativeMirrorFolder: "Renamed/Project",
  }));
  await assert.rejects(
    repository.updateProject("root-page-1", { rootPageId: "replacement" }),
    (error) => error.code === "INVALID_PROJECT_UPDATE",
  );
});

test("removing a project registry entry leaves mirror files untouched", async (t) => {
  const state = await temporaryState(t);
  const repository = new SettingsRepository({ stateDirectory: state.stateDirectory });
  const mirrorFile = path.join(state.root, "mirror", "Projects", "root-page-1", "index.md");
  await fs.mkdir(path.dirname(mirrorFile), { recursive: true });
  await fs.writeFile(mirrorFile, "# Keep me\n", "utf8");
  await repository.addProject(project());

  await repository.removeProject("root-page-1");
  assert.equal(await repository.getProject("root-page-1"), null);
  assert.equal(await fs.readFile(mirrorFile, "utf8"), "# Keep me\n");
});

test("relative mirror folders accept nested relative paths", async (t) => {
  const state = await temporaryState(t);
  const repository = new SettingsRepository({ stateDirectory: state.stateDirectory });
  await repository.addProject(project("root-page-1", {
    relativeMirrorFolder: "Clients/Acme Project",
  }));
  assert.equal((await repository.getProject("root-page-1")).relativeMirrorFolder, "Clients/Acme Project");
});

test("absolute and traversal mirror folders are rejected", async (t) => {
  const state = await temporaryState(t);
  const repository = new SettingsRepository({ stateDirectory: state.stateDirectory });

  await assert.rejects(
    repository.addProject(project("absolute", { relativeMirrorFolder: "/private/project" })),
    (error) => error.code === "UNSAFE_MIRROR_PATH",
  );
  await assert.rejects(
    repository.addProject(project("traversal", { relativeMirrorFolder: "Projects/../../escape" })),
    (error) => error.code === "UNSAFE_MIRROR_PATH",
  );
  await assert.rejects(
    repository.addProject(project("malformed", { relativeMirrorFolder: "Projects//broken" })),
    (error) => error.code === "UNSAFE_MIRROR_PATH",
  );
  assert.equal(await exists(state.settingsPath), false);
});

test("malformed JSON is reported and preserved byte-for-byte", async (t) => {
  const state = await temporaryState(t);
  const original = "{ definitely-not-json\n";
  await fs.mkdir(state.stateDirectory, { recursive: true });
  await fs.writeFile(state.settingsPath, original, "utf8");
  const repository = new SettingsRepository({ stateDirectory: state.stateDirectory });

  await assert.rejects(repository.load(), (error) => error.code === "MALFORMED_SETTINGS");
  await assert.rejects(repository.setStartAtLogin(true), (error) => error.code === "MALFORMED_SETTINGS");
  assert.equal(await fs.readFile(state.settingsPath, "utf8"), original);
});

test("unsupported schema versions are reported and preserved", async (t) => {
  const state = await temporaryState(t);
  const original = `${JSON.stringify({ ...expectedDefaults(), schemaVersion: 2 }, null, 2)}\n`;
  await fs.mkdir(state.stateDirectory, { recursive: true });
  await fs.writeFile(state.settingsPath, original, "utf8");
  const repository = new SettingsRepository({ stateDirectory: state.stateDirectory });

  await assert.rejects(repository.load(), (error) => error.code === "UNSUPPORTED_SCHEMA_VERSION");
  await assert.rejects(repository.setGlobalPause(true), (error) => error.code === "UNSUPPORTED_SCHEMA_VERSION");
  assert.equal(await fs.readFile(state.settingsPath, "utf8"), original);
});

test("invalid schema types and duplicate stored identities are not reset", async (t) => {
  const state = await temporaryState(t);
  const invalidType = `${JSON.stringify({ ...expectedDefaults(), startAtLogin: "yes" })}\n`;
  await fs.mkdir(state.stateDirectory, { recursive: true });
  await fs.writeFile(state.settingsPath, invalidType, "utf8");
  let repository = new SettingsRepository({ stateDirectory: state.stateDirectory });
  await assert.rejects(repository.load(), (error) => error.code === "INVALID_SETTINGS");
  assert.equal(await fs.readFile(state.settingsPath, "utf8"), invalidType);

  const duplicate = `${JSON.stringify({
    ...expectedDefaults(),
    projects: [project(), project()],
  })}\n`;
  await fs.writeFile(state.settingsPath, duplicate, "utf8");
  repository = new SettingsRepository({ stateDirectory: state.stateDirectory });
  await assert.rejects(repository.load(), (error) => error.code === "DUPLICATE_PROJECT");
  assert.equal(await fs.readFile(state.settingsPath, "utf8"), duplicate);
});

test("safe replacement exposes only the prior or complete next JSON document", async (t) => {
  const state = await temporaryState(t);
  const first = new SettingsRepository({ stateDirectory: state.stateDirectory });
  await first.setStartAtLogin(true);
  const observations = [];
  const observingFileSystem = {
    ...fs,
    async rename(source, destination) {
      observations.push(JSON.parse(await fs.readFile(destination, "utf8")));
      await fs.rename(source, destination);
      observations.push(JSON.parse(await fs.readFile(destination, "utf8")));
    },
  };

  await new SettingsRepository({
    stateDirectory: state.stateDirectory,
    fileSystem: observingFileSystem,
  }).setGlobalPause(true);

  assert.equal(observations.length, 2);
  assert.equal(observations[0].startAtLogin, true);
  assert.equal(observations[0].globallyPaused, false);
  assert.equal(observations[1].startAtLogin, true);
  assert.equal(observations[1].globallyPaused, true);
});

test("a failed settings rename preserves the prior valid settings", async (t) => {
  const state = await temporaryState(t);
  const first = new SettingsRepository({ stateDirectory: state.stateDirectory });
  await first.setStartAtLogin(true);
  const before = await fs.readFile(state.settingsPath, "utf8");
  const failingFileSystem = {
    ...fs,
    async rename(source, destination) {
      if (destination === state.settingsPath) {
        const error = new Error("synthetic rename failure");
        error.code = "EIO";
        throw error;
      }
      return fs.rename(source, destination);
    },
  };
  const repository = new SettingsRepository({
    stateDirectory: state.stateDirectory,
    fileSystem: failingFileSystem,
  });

  await assert.rejects(
    repository.setGlobalPause(true),
    (error) => error.code === "SETTINGS_WRITE_FAILED" && error.operation === "set_global_pause",
  );
  assert.equal(await fs.readFile(state.settingsPath, "utf8"), before);
  assert.deepEqual(
    (await fs.readdir(state.stateDirectory)).filter((name) => name.includes(".tmp-")),
    [],
  );
});

test("concurrent mutations across repository instances do not lose updates", async (t) => {
  const state = await temporaryState(t);
  const first = new SettingsRepository({ stateDirectory: state.stateDirectory });
  const second = new SettingsRepository({ stateDirectory: state.stateDirectory });

  await Promise.all([
    first.setGlobalPause(true),
    second.setStartAtLogin(true),
    first.setMainFolder(path.join(state.root, "mirror-destination")),
  ]);

  const settings = await second.load();
  assert.equal(settings.globallyPaused, true);
  assert.equal(settings.startAtLogin, true);
  assert.equal(settings.mainFolder, path.join(state.root, "mirror-destination"));
});

test("returned settings, project arrays, and records cannot mutate repository state", async (t) => {
  const state = await temporaryState(t);
  const repository = new SettingsRepository({ stateDirectory: state.stateDirectory });
  const input = project();
  await repository.addProject(input);
  input.displayTitle = "Mutated input";
  const settings = await repository.load();
  const projects = await repository.listProjects();

  assert.equal(Object.isFrozen(settings), true);
  assert.equal(Object.isFrozen(settings.connection), true);
  assert.equal(Object.isFrozen(settings.projects), true);
  assert.equal(Object.isFrozen(settings.projects[0]), true);
  assert.equal(Object.isFrozen(projects), true);
  assert.equal(Object.isFrozen(projects[0]), true);
  assert.throws(() => settings.projects.push(project("injected")), TypeError);
  assert.equal((await repository.getProject("root-page-1")).displayTitle, "Project root-page-1");
});

test("connection metadata allows only minimal non-secret identity and status", async (t) => {
  const state = await temporaryState(t);
  const repository = new SettingsRepository({ stateDirectory: state.stateDirectory });

  await assert.rejects(
    repository.setConnectionMetadata({
      status: "connected",
      workspaceId: "workspace-1",
      token: "secret-value",
    }),
    (error) => error.code === "SECRET_METADATA_REJECTED" && error.field === "connection",
  );
  await assert.rejects(
    repository.setConnectionMetadata({
      status: "connected",
      workspaceId: "workspace-1",
      authorizationHeader: "Bearer secret-value",
    }),
    (error) => error.code === "SECRET_METADATA_REJECTED",
  );
  assert.equal(await exists(state.settingsPath), false);

  await repository.setConnectionMetadata({ status: "connected", workspaceId: "workspace-1" });
  const raw = await fs.readFile(state.settingsPath, "utf8");
  assert.doesNotMatch(raw, /token|authorization|credential|secret-value/i);
});

test("settings storage has no Notion, Electron, external-folder, or database side effects", async (t) => {
  const state = await temporaryState(t);
  const mainFolder = path.join(state.root, "does-not-exist");
  const repository = new SettingsRepository({ stateDirectory: state.stateDirectory });
  await repository.setMainFolder(mainFolder);
  await repository.addProject(project());

  assert.equal(await exists(mainFolder), false);
  const repositorySource = await fs.readFile(
    path.join(__dirname, "../../packages/storage/src/settings-repository.cjs"),
    "utf8",
  );
  const adapterSource = await fs.readFile(
    path.join(__dirname, "../../packages/storage/src/settings-pause-state-provider.cjs"),
    "utf8",
  );
  assert.doesNotMatch(repositorySource + adapterSource, /require\(["'](?:electron|@notionhq\/client|sqlite3|better-sqlite3)["']\)/);
});

test("addProject atomically rejects normalized root variants and case-folded mirror folders across instances", async t => {
  const state = await temporaryState(t);
  const first = new SettingsRepository({ stateDirectory: state.stateDirectory });
  const second = new SettingsRepository({ stateDirectory: state.stateDirectory });
  const id = 'a'.repeat(32);
  const results = await Promise.allSettled([
    first.addProject(project(id)),
    second.addProject(project('AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA', { relativeMirrorFolder: 'other' })),
  ]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.status === 'rejected').reason.code, 'DUPLICATE_PROJECT');
  const existing = (await first.listProjects())[0];
  await assert.rejects(second.addProject(project('different', { relativeMirrorFolder: existing.relativeMirrorFolder.toUpperCase() })), { code: 'DUPLICATE_MIRROR_FOLDER' });
  assert.equal((await first.listProjects()).length, 1);
});
