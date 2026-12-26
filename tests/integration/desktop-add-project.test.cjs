/*
 * Purpose: Checks desktop add project behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createAddProjectService, createMirrorFolderName } = require('../../apps/desktop/main/src/add-project-ipc.cjs');
const { SettingsRepository } = require('../../packages/storage/src/settings-repository.cjs');
const { validateAddProjectCommand } = require('../../packages/shared-contracts/src/desktop-add-project.cjs');
const { createDesktopSyncCoordinator } = require('../../apps/desktop/main/src/sync-coordinator.cjs');
const { NotionHierarchyDiscovery } = require('../../packages/sync-core/src/notion-hierarchy-discovery.cjs');
const ids = ['a', 'b', 'c'].map(c => c.repeat(32));
const urlFor = id => `https://www.notion.so/${id}`;
const url = urlFor(ids[0]);
const project = (id = ids[1], folder = 'old-folder') => ({ rootPageId: id, rootPageUrl: urlFor(id), displayTitle: 'Existing', relativeMirrorFolder: folder, paused: false });
const page = id => ({ object: 'page', id, properties: { title: { type: 'title', title: [{ plain_text: 'Engineering Wiki' }] } } });
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'docnest-r03-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const storage = path.join(dir, 'mirrors');
  await fs.mkdir(storage);
  const repository = new SettingsRepository({ stateDirectory: path.join(dir, 'state') });
  await repository.setMainFolder(storage);
  await repository.setConnectionMetadata({ status: 'connected', workspaceId: 'workspace' });
  let token = 'fixture-token';
  const requests = { pages: 0, blocks: 0 };
  const reader = { retrievePage: async id => { requests.pages++; return page(id); }, async *iterateBlockChildren() { requests.blocks++; assert.fail('Add Project must never list blocks'); } };
  const runs = [];
  const coordinator = { runProject: input => { runs.push(input); return new Promise(() => {}); } };
  const makeService = (syncCoordinator = coordinator) => createAddProjectService({ repository, credentialStore: { readToken: async () => token }, createReader: () => reader, syncCoordinator });
  return { dir, storage, repository, reader, requests, runs, makeService, service: makeService(), changeToken: () => { token = 'changed'; } };
}
const validate = (service, notionRootUrl = url) => service.perform({ type: 'validateRoot', notionRootUrl });
const register = (service, firstSync = 'syncLater', notionRootUrl = url) => service.perform({ type: 'registerValidatedProject', notionRootUrl, firstSync });
test('exact desktop command requires firstSync and rejects paths/extra keys', () => {
  for (const firstSync of ['syncNow', 'syncLater']) assert.equal(validateAddProjectCommand({ type: 'registerValidatedProject', notionRootUrl: url, firstSync }).firstSync, firstSync);
  for (const extra of [{}, { firstSync: 'full' }, { firstSync: 'syncNow', path: '/tmp' }]) assert.throws(() => validateAddProjectCommand({ type: 'registerValidatedProject', notionRootUrl: url, ...extra }));
});
test('safe naming, Unicode byte bounds, deterministic collisions, and fallback', () => {
  assert.equal(createMirrorFolderName('Engineering Wiki', ids[0], []), 'engineering-wiki_notion-mirror');
  assert.equal(createMirrorFolderName('../ / Evil\\:*', ids[0], []), 'evil_notion-mirror');
  assert.equal(createMirrorFolderName('..', ids[0], []), 'project-aaaaaaaa_notion-mirror');
  assert.equal(createMirrorFolderName('Engineering Wiki', ids[0], [{ relativeMirrorFolder: 'engineering-wiki_notion-mirror' }], ['ENGINEERING-WIKI-2_NOTION-MIRROR']), 'engineering-wiki-3_notion-mirror');
  for (const title of ['/', '..', '../foo', '\\absolute', '\u0000', '📚'.repeat(500)]) {
    const name = createMirrorFolderName(title, ids[0], []);
    assert.equal(path.basename(name), name);
    assert.ok(Buffer.byteLength(name) < 255);
  }
});
for (const input of [url, `https://notion.so/Title-${ids[0]}?source=copy#section`, `https://app.notion.com/p/${ids[0]}`, `https://www.notion.so/AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA`]) test(`valid URL: ${input}`, async t => {
  const f = await fixture(t);
  assert.equal((await validate(f.service, input)).phase, 'validated');
  assert.equal(f.requests.pages, 1);
});
for (const input of [`http://notion.so/${ids[0]}`, `https://evil.com/${ids[0]}`, 'https://notion.so/no-id', `https://notion.so.evil.com/${ids[0]}`, `https://user:pass@notion.so/${ids[0]}`, `https://notion.so:8443/${ids[0]}`, `https://notion.so\\evil/${ids[0]}`, 'not a URL']) test(`invalid URL: ${input}`, async t => {
  const f = await fixture(t);
  assert.equal((await validate(f.service, input)).failure.kind, 'unavailableRoot');
  assert.equal(f.requests.pages, 0);
});
for (const result of [null, { ...page(ids[0]), object: 'database' }, page(ids[1]), { ...page(ids[0]), archived: true }, { ...page(ids[0]), in_trash: true }, { object: 'page', id: ids[0], properties: {} }]) test('inaccessible, deleted, or malformed root does not register', async t => {
  const f = await fixture(t); f.reader.retrievePage = async () => result;
  assert.equal((await validate(f.service)).failure.kind, 'unavailableRoot');
  await register(f.service);
  assert.equal((await f.repository.listProjects()).length, 0);
});
test('remote failure clears progress and allows recovery', async t => {
  const f = await fixture(t); const retrieve = f.reader.retrievePage;
  f.reader.retrievePage = async () => { throw Error('private response'); };
  const failed = await validate(f.service);
  assert.equal(failed.failure.kind, 'unavailableRoot'); assert.equal(failed.validationProgress, null);
  assert.ok(!JSON.stringify(failed).includes('private response'));
  f.reader.retrievePage = retrieve;
  assert.equal((await validate(f.service)).phase, 'validated');
});
test('normalized exact duplicate URLs are rejected', async t => {
  const f = await fixture(t);
  await f.repository.addProject(project('AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA'));
  assert.equal((await validate(f.service)).failure.kind, 'duplicate');
});
test('parent and descendant roots register independently with distinct namespaces', async t => {
  const f = await fixture(t);
  f.reader.retrievePage = async id => ({ ...page(id), parent: { type: 'page_id', page_id: ids[0] } });
  await validate(f.service); await register(f.service);
  await validate(f.service, urlFor(ids[1])); await register(f.service, 'syncLater', urlFor(ids[1]));
  const projects = await f.repository.listProjects();
  assert.equal(projects.length, 2);
  assert.deepEqual(projects.map(p => p.relativeMirrorFolder), ['engineering-wiki_notion-mirror', 'engineering-wiki-2_notion-mirror']);
  assert.equal(f.requests.blocks, 0);
});
for (const sameRoot of [true, false]) test(`concurrent service instances serialize registration: sameRoot=${sameRoot}`, async t => {
  const f = await fixture(t); const second = f.makeService(); const secondUrl = sameRoot ? url : urlFor(ids[1]);
  await Promise.all([validate(f.service), validate(second, secondUrl)]);
  const results = await Promise.all([register(f.service, 'syncNow'), register(second, 'syncNow', secondUrl)]);
  const projects = await f.repository.listProjects();
  assert.equal(projects.length, sameRoot ? 1 : 2);
  assert.equal(f.runs.length, projects.length);
  assert.equal(new Set(projects.map(p => p.relativeMirrorFolder.toLowerCase())).size, projects.length);
  if (sameRoot) assert.ok(results.some(r => r.failure?.kind === 'duplicate'));
  assert.equal(f.requests.pages, 2);
});
for (const change of ['duplicate', 'destination', 'connection', 'token', 'url', 'removed', 'replaced', 'symlink', 'file']) test(`registration safely rechecks ${change}`, async t => {
  const f = await fixture(t); await validate(f.service);
  if (change === 'duplicate') await f.repository.addProject(project(ids[0]));
  if (change === 'destination') await f.repository.setMainFolder(null);
  if (change === 'connection') await f.repository.setConnectionMetadata({ status: 'connected', workspaceId: 'different' });
  if (change === 'token') f.changeToken();
  if (['removed', 'replaced', 'symlink', 'file'].includes(change)) {
    await fs.rename(f.storage, f.storage + '-old');
    if (change === 'replaced') await fs.mkdir(f.storage);
    if (change === 'symlink') await fs.symlink(f.storage + '-old', f.storage);
    if (change === 'file') await fs.writeFile(f.storage, 'unmanaged');
  }
  const before = (await f.repository.listProjects()).length;
  const result = await register(f.service, 'syncNow', change === 'url' ? url + '?changed' : url);
  assert.equal(result.phase, 'validationFailure');
  assert.equal((await f.repository.listProjects()).length, before);
  assert.equal(f.runs.length, 0);
  assert.equal(f.requests.pages, 1);
});
for (const unavailable of [null, '/nonexistent-docnest-r03-volume']) test('missing storage fails without creating a path', async t => {
  const f = await fixture(t); await f.repository.setMainFolder(unavailable);
  assert.equal((await validate(f.service)).failure.kind, 'destinationUnavailable');
  assert.equal((await f.repository.listProjects()).length, 0);
});
test('unmanaged files, folders, and symlinks remain untouched on late collisions', async t => {
  const f = await fixture(t); await validate(f.service);
  const first = path.join(f.storage, 'ENGINEERING-WIKI_NOTION-MIRROR');
  await fs.writeFile(first, 'unmanaged');
  const second = path.join(f.storage, 'engineering-wiki-2_notion-mirror');
  await fs.mkdir(second); await fs.writeFile(path.join(second, 'keep'), 'existing');
  const third = path.join(f.storage, 'engineering-wiki-3_notion-mirror');
  await fs.symlink(second, third);
  assert.equal((await register(f.service)).phase, 'default');
  assert.equal((await f.repository.listProjects())[0].relativeMirrorFolder, 'engineering-wiki-4_notion-mirror');
  assert.equal(await fs.readFile(first, 'utf8'), 'unmanaged');
  assert.equal(await fs.readFile(path.join(second, 'keep'), 'utf8'), 'existing');
  assert.ok((await fs.lstat(third)).isSymbolicLink());
  assert.deepEqual((await fs.readdir(f.storage)).sort(), [path.basename(first), path.basename(second), path.basename(third)].sort());
});
test('repeated concurrent commands register once and Sync Now starts one Full', async t => {
  const f = await fixture(t); await Promise.all([validate(f.service), validate(f.service)]);
  await Promise.all([register(f.service, 'syncNow'), register(f.service, 'syncNow')]);
  assert.equal((await f.repository.listProjects()).length, 1);
  assert.deepEqual(f.runs, [{ projectKey: ids[0], mode: 'full' }]);
  assert.deepEqual(f.requests, { pages: 1, blocks: 0 });
});
test('Sync Later reserves only a registry namespace without content fetch or filesystem output', async t => {
  const f = await fixture(t); await validate(f.service); await register(f.service);
  assert.equal((await f.repository.listProjects()).length, 1); assert.equal(f.runs.length, 0);
  assert.deepEqual(await fs.readdir(f.storage), []);
  assert.deepEqual(f.requests, { pages: 1, blocks: 0 });
});
for (const synchronous of [true, false]) test(`sync start failure preserves successful registration: synchronous=${synchronous}`, async t => {
  const f = await fixture(t);
  const service = f.makeService({ runProject() { if (synchronous) throw Error('start failed'); return Promise.reject(Error('start failed')); } });
  await validate(service); assert.equal((await register(service, 'syncNow')).phase, 'default');
  assert.equal((await f.repository.listProjects()).length, 1);
});
test('coordinator sync failure records failure without unregistering', async t => {
  const f = await fixture(t);
  const coordinator = createDesktopSyncCoordinator({ stateDirectory: path.join(f.dir, 'state'), repository: f.repository, runtime: { runProject: async () => { throw Error('failed'); } } });
  const service = f.makeService(coordinator);
  await validate(service); await register(service, 'syncNow'); await coordinator.whenIdle();
  assert.equal((await f.repository.listProjects()).length, 1);
  assert.equal(coordinator.getProjectState(ids[0]).latestResult.outcome, 'failed');
});
test('validation exposes simple root progress and clears it on completion', async t => {
  const f = await fixture(t); let release, reached;
  const gate = new Promise(r => { release = r; }); const checking = new Promise(r => { reached = r; });
  f.reader.retrievePage = async id => { reached(); await gate; return page(id); };
  const pending = validate(f.service); await checking;
  const snapshot = await f.service.getSnapshot();
  assert.deepEqual(snapshot.validationProgress, { stage: 'root', waitingUntil: null });
  release(); assert.equal((await pending).validationProgress, null);
  assert.equal(snapshot.validationProgress.stage, 'root');
});
test('30,000 nested synthetic blocks: zero block-list requests and zero hierarchy traversals', async t => {
  const f = await fixture(t);
  await f.repository.addProject(project(ids[1], 'existing-1'));
  await f.repository.addProject(project(ids[2], 'existing-2'));
  const nested = new Map(Array.from({ length: 30_000 }, (_, i) => [i === 0 ? ids[0] : `block-${i - 1}`, { id: `block-${i}`, type: 'paragraph', has_children: i < 29_999 }]));
  let traversals = 0;
  const original = NotionHierarchyDiscovery.prototype.discover;
  NotionHierarchyDiscovery.prototype.discover = async function(...args) { traversals++; return original.apply(this, args); };
  t.after(() => { NotionHierarchyDiscovery.prototype.discover = original; });
  const { NotionReader } = require('../../packages/sync-core/src/notion-reader.cjs');
  const reader = new NotionReader({ api: {
    async retrievePage({ pageId }) { f.requests.pages++; return page(pageId); },
    async listBlockChildren({ blockId }) { f.requests.blocks++; return { results: nested.has(blockId) ? [nested.get(blockId)] : [], has_more: false }; },
  } });
  const service = createAddProjectService({ repository: f.repository,
    credentialStore: { readToken: async () => 'fixture-token' }, createReader: () => reader, syncCoordinator: {} });
  assert.equal((await validate(service)).phase, 'validated');
  assert.equal((await register(service)).phase, 'default');
  assert.equal(nested.size, 30_000);
  assert.deepEqual(f.requests, { pages: 1, blocks: 0 }); assert.equal(traversals, 0);
});

for (const barrier of ['storage', 'shutdown']) test(`coordinator ${barrier} blocks registration and starts no sync`, async t => {
  const f = await fixture(t);
  const coordinator = createDesktopSyncCoordinator({ stateDirectory: path.join(f.dir, 'state'), repository: f.repository, runtime: { beginStorageChange: () => ({ wait: async () => {}, release() {} }) } });
  const service = f.makeService(coordinator);
  await validate(service);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const active = barrier === 'storage' ? coordinator.withStorageChange(() => gate) : coordinator.shutdown();
  await new Promise(setImmediate);
  assert.equal((await register(service, 'syncNow')).phase, 'validationFailure');
  assert.equal((await f.repository.listProjects()).length, 0);
  release(); await active;
});

test('unwritable destination fails validation and late registration without output', async t => {
  const f = await fixture(t);
  await validate(f.service);
  await fs.chmod(f.storage, 0o555);
  t.after(() => fs.chmod(f.storage, 0o755).catch(() => {}));
  assert.equal((await register(f.service)).failure.kind, 'destinationUnavailable');
  assert.equal((await validate(f.service)).failure.kind, 'destinationUnavailable');
  assert.equal((await f.repository.listProjects()).length, 0);
});

test('Electron IPC validates the contract and forwards firstSync to the shared coordinator', async t => {
  const { registerAddProjectIpc } = require('../../apps/desktop/main/src/add-project-ipc.cjs');
  const { SettingsRepository } = require('../../packages/storage/src/settings-repository.cjs');
  const { MacOSKeychainCredentialStore } = require('../../packages/platform-macos/src/macos-keychain-credential-store.cjs');
  const Module = require('node:module');
  const f = await fixture(t);
  const stateDirectory = path.join(f.dir, 'state');
  const repository = new SettingsRepository({ stateDirectory });
  await repository.setMainFolder(f.storage);
  await repository.setConnectionMetadata({ status: "connected", workspaceId: "workspace" });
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

test('API root identity spelling is retained for the existing sync engine', async t => {
  const f = await fixture(t);
  const remoteId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  f.reader.retrievePage = async () => page(remoteId);
  await validate(f.service); await register(f.service, 'syncNow');
  assert.equal((await f.repository.listProjects())[0].rootPageId, remoteId);
  assert.equal(f.runs[0].projectKey, remoteId);
  const discovery = new NotionHierarchyDiscovery({ reader: { retrievePage: f.reader.retrievePage, async *iterateBlockChildren() {} } });
  assert.equal((await discovery.discover(remoteId)).complete, true);
});

test('settings write failure leaves registry and destination unchanged', async t => {
  const f = await fixture(t); await validate(f.service);
  const fileSystem = f.repository.fs;
  f.repository.fs = new Proxy(fileSystem, { get(target, key) {
    if (key === 'rename') return async () => { throw Error('injected settings failure'); };
    return target[key];
  } });
  assert.equal((await register(f.service, 'syncNow')).phase, 'validationFailure');
  assert.equal((await f.repository.listProjects()).length, 0);
  assert.deepEqual(await fs.readdir(f.storage), []);
  assert.equal(f.runs.length, 0);
});

for (const change of ['connection', 'destination']) test(`changed ${change} during metadata retrieval fails without a second Notion request`, async t => {
  const f = await fixture(t);
  f.reader.retrievePage = async id => {
    f.requests.pages++;
    if (change === 'connection') await f.repository.setConnectionMetadata({ status: 'connected', workspaceId: 'changed' });
    else await f.repository.setMainFolder(null);
    return page(id);
  };
  assert.equal((await validate(f.service)).phase, 'validationFailure');
  assert.equal((await f.repository.listProjects()).length, 0);
  assert.deepEqual(f.requests, { pages: 1, blocks: 0 });
});
