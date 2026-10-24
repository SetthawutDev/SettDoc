const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createAddProjectService, createMirrorFolderName } = require('../../code/apps/desktop/main/src/add-project-ipc.cjs');
const { validateAddProjectCommand } = require('../../code/packages/shared-contracts/src/desktop-add-project.cjs');
const { createDesktopSyncCoordinator } = require('../../code/apps/desktop/main/src/sync-coordinator.cjs');
const ids = ['a', 'b', 'c'].map(c => c.repeat(32));
const url = `https://www.notion.so/${ids[0]}`;
const project = (id = ids[1]) => ({ rootPageId: id, rootPageUrl: `https://www.notion.so/${id}`, displayTitle: 'Existing', relativeMirrorFolder: 'old-folder', paused: false });
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'docnest-i23-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const settings = { mainFolder: dir, connection: { status: 'connected' }, projects: [] };
  const repository = { load: async () => settings, listProjects: async () => settings.projects, getProject: async key => settings.projects.find(p => p.rootPageId === key), addProject: async p => { settings.projects.push(p); } };
  const children = new Map();
  let unsafe = false;
  const reader = { retrievePage: async id => ({ object: "page", id, properties: { title: { type: 'title', title: [{ plain_text: 'Engineering Wiki' }] } } }), async *iterateBlockChildren(id) { if (unsafe) throw Error('incomplete'); for (const child of children.get(id) ?? []) yield { id: child, type: 'child_page', child_page: { title: 'Child' }, has_children: true }; } };
  const runs = [];
  const service = createAddProjectService({ repository, credentialStore: { readToken: async () => 'test' }, createReader: () => reader, syncCoordinator: { runProject: input => { runs.push(input); return new Promise(() => {}); } } });
  return { service, settings, children, runs, repository, reader, unsafe: () => { unsafe = true; } };
}
const validate = service => service.perform({ type: 'validateRoot', notionRootUrl: url });
const register = (service, firstSync = 'syncLater') => service.perform({ type: 'registerValidatedProject', notionRootUrl: url, firstSync });
test('exact desktop command requires firstSync and rejects paths/extra keys', () => {
  for (const firstSync of ['syncNow', 'syncLater']) assert.equal(validateAddProjectCommand({ type: 'registerValidatedProject', notionRootUrl: url, firstSync }).firstSync, firstSync);
  for (const extra of [{}, { firstSync: 'full' }, { firstSync: 'syncNow', path: '/tmp' }]) assert.throws(() => validateAddProjectCommand({ type: 'registerValidatedProject', notionRootUrl: url, ...extra }));
});
test('safe new naming, deterministic collisions, and stable fallback', () => {
  assert.equal(createMirrorFolderName('Engineering Wiki', ids[0], []), 'engineering-wiki_notion-mirror');
  assert.equal(createMirrorFolderName('../ / Evil\\:*', ids[0], []), 'evil_notion-mirror');
  assert.equal(createMirrorFolderName('..', ids[0], []), 'project-aaaaaaaa_notion-mirror');
  assert.equal(createMirrorFolderName('Engineering Wiki', ids[0], [{ relativeMirrorFolder: 'engineering-wiki_notion-mirror' }], ['ENGINEERING-WIKI-2_NOTION-MIRROR']), 'engineering-wiki-3_notion-mirror');
  for (const title of ['/', '..', '../foo', '\\absolute', '\u0000']) assert.equal(path.basename(createMirrorFolderName(title, ids[0], [])), createMirrorFolderName(title, ids[0], []));
});
for (const relationship of ['duplicate', 'descendant', 'ancestor', 'unrelated', 'unsafe']) test(`identity hierarchy: ${relationship}`, async t => {
  const f = await fixture(t);
  f.settings.projects.push(project(relationship === 'duplicate' ? ids[0] : ids[1]));
  if (relationship === 'descendant') f.children.set(ids[1], [ids[0]]);
  if (relationship === 'ancestor') f.children.set(ids[0], [ids[1]]);
  if (relationship === 'unsafe') f.unsafe();
  const result = await validate(f.service);
  if (relationship === 'unrelated') assert.equal(result.phase, 'validated');
  else {
    assert.equal(result.failure.kind, relationship === 'duplicate' ? 'duplicate' : relationship === 'unsafe' ? 'unavailableRoot' : 'overlap');
    if (['ancestor', 'descendant'].includes(relationship)) { assert.equal(result.failure.existingProjectTitle, 'Existing'); assert.equal(result.failure.existingProjectKey, ids[1]); }
    await register(f.service);
    assert.equal(f.settings.projects.length, 1);
  }
});
for (const change of ['duplicate', 'overlap', 'destination', 'unsafe', 'url']) test(`registration rechecks ${change}`, async t => {
  const f = await fixture(t);
  await validate(f.service);
  if (change === 'duplicate') f.settings.projects.push(project(ids[0]));
  if (change === 'overlap' || change === 'unsafe') { f.settings.projects.push(project()); if (change === 'overlap') f.children.set(ids[1], [ids[0]]); else f.unsafe(); }
  if (change === 'destination') f.settings.mainFolder = null;
  const before = f.settings.projects.length;
  const result = change === 'url' ? await f.service.perform({ type: 'registerValidatedProject', notionRootUrl: url + '?changed', firstSync: 'syncNow' }) : await register(f.service);
  assert.equal(result.phase, 'validationFailure');
  assert.equal(f.settings.projects.length, before);
  assert.equal(f.runs.length, 0);
});
test('unmanaged collision is rechecked and old project folder stays unchanged', async t => {
  const f = await fixture(t);
  f.settings.projects.push(project());
  await validate(f.service);
  await fs.mkdir(path.join(f.settings.mainFolder, 'ENGINEERING-WIKI_NOTION-MIRROR'));
  await register(f.service);
  assert.equal(f.settings.projects[1].relativeMirrorFolder, 'engineering-wiki-2_notion-mirror');
  assert.equal(f.settings.projects[0].relativeMirrorFolder, 'old-folder');
});
test('concurrent validation and Sync Now register once and start one Full without waiting', async t => {
  const f = await fixture(t);
  await Promise.all([validate(f.service), validate(f.service)]);
  const results = await Promise.all([register(f.service, 'syncNow'), register(f.service, 'syncNow')]);
  assert.equal(results[0].phase, 'default');
  assert.equal(f.settings.projects.length, 1);
  assert.deepEqual(f.runs, [{ projectKey: ids[0], mode: 'full' }]);
});
test('Sync Later has no immediate run or manufactured result', async t => {
  const f = await fixture(t);
  await validate(f.service); await register(f.service);
  assert.equal(f.settings.projects.length, 1); assert.equal(f.runs.length, 0);
});
test('coordinator first-sync rejection records failure without unregistering', async t => {
  const f = await fixture(t);
  const coordinator = createDesktopSyncCoordinator({ stateDirectory: f.settings.mainFolder, repository: f.repository, runtime: { runProject: async () => { throw Error('failed'); } } });
  const service = createAddProjectService({ repository: f.repository, credentialStore: { readToken: async () => 'test' }, createReader: () => f.reader, syncCoordinator: coordinator });
  await validate(service); await register(service, 'syncNow'); await coordinator.whenIdle();
  assert.equal(f.settings.projects.length, 1);
  assert.equal(coordinator.getProjectState(ids[0]).latestResult.outcome, 'failed');
});

test('unsupported database hierarchy boundary fails closed', async t => {
  const f = await fixture(t);
  f.settings.projects.push(project());
  f.reader.iterateBlockChildren = async function* () { yield { id: ids[2], type: 'child_database', has_children: false }; };
  const result = await validate(f.service);
  assert.equal(result.failure.kind, 'unavailableRoot');
  await register(f.service);
  assert.equal(f.settings.projects.length, 1);
});

test('validation snapshots expose live scan counts without mutating earlier snapshots', async t => {
  const f = await fixture(t);
  f.settings.projects.push(project());
  let release, reached;
  const gate = new Promise(resolve => { release = resolve; });
  const scanning = new Promise(resolve => { reached = resolve; });
  f.reader.iterateBlockChildren = async function* (id) {
    if (id === ids[0]) {
      yield { id: ids[2], type: 'paragraph', has_children: false };
      reached();
      await gate;
    }
  };
  const pending = validate(f.service);
  await scanning;
  const during = await f.service.getSnapshot();
  assert.deepEqual(during.validationProgress, {
    stage: 'hierarchy', startedAt: during.validationProgress.startedAt,
    pagesChecked: 1, blocksChecked: 1, currentPageTitle: 'Engineering Wiki',
    projectsChecked: 0, totalProjects: 1, waitingUntil: null,
  });
  assert.ok(Number.isFinite(during.validationProgress.startedAt));
  release();
  const final = await pending;
  assert.equal(final.phase, 'validated');
  assert.equal(final.validationProgress, null);
  assert.equal(during.validationProgress.pagesChecked, 1);
  assert.equal(during.validationProgress.stage, 'hierarchy');
  assert.equal(f.settings.projects.length, 1);
});

test('root lookup progress clears after failure and registration rechecks report progress', async t => {
  const f = await fixture(t);
  await validate(f.service);
  const retrieve = f.reader.retrievePage;
  let release, reached;
  const gate = new Promise(resolve => { release = resolve; });
  const checking = new Promise(resolve => { reached = resolve; });
  f.reader.retrievePage = async (...args) => { reached(); await gate; return retrieve(...args); };
  const pending = register(f.service);
  await checking;
  assert.equal((await f.service.getSnapshot()).validationProgress.stage, 'root');
  release();
  assert.equal((await pending).validationProgress, null);
  assert.equal(f.settings.projects.length, 1);
  f.reader.retrievePage = async () => { throw Error('private response'); };
  const failed = await validate(f.service);
  assert.equal(failed.phase, 'validationFailure');
  assert.equal(failed.validationProgress, null);
});

test('inaccessible root fails validation', async t => {
  const f = await fixture(t);
  f.reader.retrievePage = async () => { throw Error('inaccessible'); };
  assert.equal((await validate(f.service)).failure.kind, 'unavailableRoot');
  await register(f.service);
  assert.equal(f.settings.projects.length, 0);
});

test('Electron IPC validates the contract and forwards firstSync to the shared coordinator', async t => {
  const { registerAddProjectIpc } = require('../../code/apps/desktop/main/src/add-project-ipc.cjs');
  const { SettingsRepository } = require('../../code/packages/storage/src/settings-repository.cjs');
  const { MacOSKeychainCredentialStore } = require('../../code/packages/platform-macos/src/macos-keychain-credential-store.cjs');
  const Module = require('node:module');
  const f = await fixture(t);
  const stateDirectory = path.join(f.settings.mainFolder, 'state');
  const repository = new SettingsRepository({ stateDirectory });
  await repository.setMainFolder(f.settings.mainFolder);
  const handlers = new Map();
  const originalLoad = Module._load;
  const originalReadToken = MacOSKeychainCredentialStore.prototype.readToken;
  const originalFetch = globalThis.fetch;
  t.after(() => { Module._load = originalLoad; MacOSKeychainCredentialStore.prototype.readToken = originalReadToken; globalThis.fetch = originalFetch; });
  Module._load = function(name, ...args) {
    if (name === 'electron') return { app: { getPath: () => stateDirectory }, ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) }, dialog: {} };
    return originalLoad.call(this, name, ...args);
  };
  MacOSKeychainCredentialStore.prototype.readToken = async () => 'test';
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ object: 'page', ...await f.reader.retrievePage(ids[0]) }) });
  const runs = [];
  registerAddProjectIpc({ syncCoordinator: { runProject: input => { runs.push(input); return new Promise(() => {}); } } });
  const perform = handlers.get('docnest:add-project:perform');
  await assert.rejects(perform(null, { type: 'registerValidatedProject', notionRootUrl: url }), TypeError);
  assert.equal((await perform(null, { type: 'validateRoot', notionRootUrl: url })).phase, 'validated');
  assert.equal((await perform(null, { type: 'registerValidatedProject', notionRootUrl: url, firstSync: 'syncNow' })).phase, 'default');
  assert.equal((await repository.listProjects()).length, 1);
  assert.deepEqual(runs, [{ projectKey: ids[0], mode: 'full' }]);
});
