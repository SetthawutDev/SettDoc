/*
 * Purpose: Checks desktop update checker behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createUpdateChecker, compareVersions, validateReleaseUrl, API_URL, PERIOD, COOLDOWN } = require("../../apps/desktop/main/src/update-checker.cjs");
const root = "https://github.com/SetthawutDev/SettDoc-Releases/releases";
function release(version = "1.0.1", overrides = {}) {
  return { tag_name: `v${version}`, html_url: `${root}/tag/v${version}`, draft: false, prerelease: false, published_at: "2026-11-03T00:00:00Z",
    assets: [{ name: `SettDoc-${version}-arm64-local.dmg`, state: "uploaded", size: 123,
      browser_download_url: `${root}/download/v${version}/SettDoc-${version}-arm64-local.dmg` }], ...overrides };
}
function response(body, status = 200, headers = {}) { return { ok: status === 200, status, headers: new Headers(headers), json: async () => body }; }
function harness(options = {}) {
  let time = 0, calls = 0;
  const timers = new Set(), opened = [], changes = [];
  const checker = createUpdateChecker({ currentVersion: "1.0.0", platform: "darwin", arch: "arm64",
    now: () => time, openExternal: async url => { opened.push(url); },
    fetch: async (url, request) => { calls++; assert.equal(url, API_URL); assert.equal(request.headers.Authorization, undefined); return response(release()); },
    setTimer: (fn, delay) => { const timer = { fn: () => { timers.delete(timer); fn(); }, delay }; timers.add(timer); return timer; }, clearTimer: timer => timers.delete(timer), ...options });
  checker.subscribe(snapshot => changes.push(snapshot));
  return { checker, timers, opened, changes, calls: () => calls, advance: amount => { time += amount; } };
}
for (const [installed, latest, status] of [["1.0.0", "1.0.0", "upToDate"], ["1.0.0", "1.0.1", "available"], ["2.0.0", "1.0.1", "upToDate"], ["1.0.1-beta.2", "1.0.1", "available"], ["1.0.1+local", "1.0.1", "upToDate"]]) {
  test(`${installed} vs ${latest}: ${status}`, async () => {
    const h = harness({ currentVersion: installed, fetch: async () => response(release(latest)) });
    assert.equal(h.checker.getSnapshot().status, "notChecked");
    const result = await h.checker.check();
    assert.equal(result.status, status); assert.equal(result.currentVersion, installed);
    assert.equal(result.downloadAvailable, status === "available");
    assert.deepEqual(h.changes.map(change => change.status), ["checking", status]);
    assert.equal(h.opened.length, 0);
  });
}
test("semantic version precedence, numeric prereleases and build metadata", () => {
  for (const [a, b] of [["1.10.0", "1.9.9"], ["2.0.0", "1.99.99"], ["1.0.0-beta.11", "1.0.0-beta.2"], ["1.0.0-beta", "1.0.0-1"], ["1.0.0-a.b", "1.0.0-a"], ["99999999999999999.0.0", "99999999999999998.0.0"]]) assert.equal(compareVersions(a, b), 1);
  assert.equal(compareVersions("1.0.0+build1", "1.0.0+build2"), 0);
  for (const bad of ["", "1.0", "01.0.0", "1.0.0-01", "one", "1.0.0\n"]) assert.throws(() => compareVersions(bad, "1.0.0"));
});
for (const bad of [null, {}, release("bad"), release("01.0.1"), release("1.0.1-beta"), release("1.0.1", { draft: true }), release("1.0.1", { prerelease: true }), release("1.0.1", { published_at: null }), release("1.0.1", { assets: null }), release("1.0.1", { html_url: "https://evil.example" })]) {
  test(`rejects invalid/nonstable response ${JSON.stringify(bad?.tag_name)} ${bad?.draft} ${bad?.prerelease} ${bad?.html_url}`, async () => {
    const h = harness({ fetch: async () => response(bad) });
    assert.equal((await h.checker.check()).status, "failed");
    await assert.rejects(h.checker.openRelease({ download: true }));
  });
}
for (const status of [404, 500, 503, 403, 429]) test(`API ${status} is unable to check`, async () => {
  const h = harness({ fetch: async () => response(null, status) });
  assert.equal((await h.checker.check()).status, "failed");
  assert.equal(h.checker.getSnapshot().downloadAvailable, false);
});
test("offline and invalid JSON fail without escaping into callers", async () => {
  for (const fetch of [async () => { throw new Error("offline"); }, async () => ({ ok: true, json: async () => { throw new SyntaxError(); } })]) {
    assert.equal((await harness({ fetch }).checker.check()).status, "failed");
  }
});
test("timeout covers both connection and response body, aborts and permits later retry", async () => {
  for (const stallBody of [false, true]) {
    let signal;
    const h = harness({ fetch: async (_url, options) => { signal = options.signal; return stallBody ? { ok: true, json: () => new Promise(() => {}) } : new Promise(() => {}); } });
    const pending = h.checker.check();
    [...h.timers][0].fn();
    assert.equal((await pending).status, "failed"); assert.equal(signal.aborted, true); assert.equal(h.timers.size, 0);
  }
});
test("startup is delayed, periodic checks are infrequent, start is idempotent and stop clears timers", async () => {
  const h = harness(); h.checker.start(); h.checker.start();
  assert.equal(h.calls(), 0); assert.equal(h.timers.size, 2);
  [...h.timers].find(timer => timer.delay === 15000).fn();
  await h.checker.check(); assert.equal(h.calls(), 1);
  h.advance(PERIOD); [...h.timers].find(timer => timer.delay === PERIOD).fn();
  await h.checker.check(); assert.equal(h.calls(), 2);
  h.checker.stop(); assert.equal((await h.checker.check()).status, "available"); assert.equal(h.calls(), 2);
});
test("manual spam and concurrent checks share a request and respect cooldown", async () => {
  const h = harness();
  await Promise.all(Array.from({ length: 20 }, () => h.checker.check()));
  await h.checker.check(); assert.equal(h.calls(), 1);
  h.advance(COOLDOWN); await h.checker.check(); assert.equal(h.calls(), 2);
});
test("rate limit honors reset and Retry-After, including manual checks", async () => {
  let calls = 0;
  const h = harness({ fetch: async () => { calls++; return response(null, 429, { "retry-after": "30000", "x-ratelimit-reset": "40000" }); } });
  await h.checker.check(); h.advance(PERIOD); await h.checker.check(); assert.equal(calls, 1);
  h.advance(40000000); await h.checker.check(); assert.equal(calls, 2);
});
test("official release page opens only after explicit action; notes and download use same validated page", async () => {
  const h = harness(); await h.checker.check(); assert.deepEqual(h.opened, []);
  await h.checker.openRelease({ download: true }); await h.checker.openRelease();
  assert.deepEqual(h.opened, [`${root}/tag/v1.0.1`, `${root}/tag/v1.0.1`]);
});
test("external URL allowlist rejects foreign repositories, hosts, credentials, paths and schemes", () => {
  for (const url of ["javascript:alert(1)", "file:///tmp/test", `${root}/tag/v1.0.1?x=1`, `${root}/tag/v1.0.1#notes`, `${root}/../evil`, "https://github.com.evil.example/SetthawutDev/SettDoc-Releases/releases/tag/v1.0.1", "https://user@github.com/SetthawutDev/SettDoc-Releases/releases/tag/v1.0.1", "https://github.com/Other/Repo/releases/tag/v1.0.1"]) assert.throws(() => validateReleaseUrl(url, "v1.0.1"));
});
test("requires a published matching ARM64 DMG; Intel, empty, spoofed assets and non-macOS hosts cannot download", async () => {
  const valid = release();
  for (const options of [{ arch: "x64" }, { platform: "linux" }, ...[
    [], [{ ...valid.assets[0], name: "SettDoc-1.0.1-x64-local.dmg" }], [{ ...valid.assets[0], state: "new" }],
    [{ ...valid.assets[0], browser_download_url: "https://evil.example/a.dmg" }], [{ ...valid.assets[0], size: 0 }], [{ ...valid.assets[0], size: "123" }],
  ].map(assets => ({ fetch: async () => response({ ...valid, assets }) }))]) {
    const h = harness(options); assert.equal((await h.checker.check()).status, "available");
    assert.equal(h.checker.getSnapshot().downloadAvailable, false);
    await assert.rejects(h.checker.openRelease({ download: true })); assert.equal(h.opened.length, 0);
  }
});

test("failed recheck retains known version and notes, disables stale download, and recovers after cooldown", async () => {
  let fail = false;
  const h = harness({ fetch: async () => { if (fail) throw new Error("offline"); return response(release()); } });
  await h.checker.check(); fail = true; h.advance(COOLDOWN);
  const failed = await h.checker.check();
  assert.equal(failed.status, "failed"); assert.equal(failed.availableVersion, "1.0.1"); assert.equal(failed.downloadAvailable, false);
  await assert.rejects(h.checker.openRelease({ download: true }));
  fail = false; h.advance(COOLDOWN); assert.equal((await h.checker.check()).status, "available");
});

test("Settings IPC manual check and download are authorized, exact commands; subscriptions do not touch synchronization", async t => {
  const fs = require("node:fs/promises"), path = require("node:path"), os = require("node:os"), vm = require("node:vm");
  const { createRequire } = require("node:module");
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-update-ipc-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const handlers = new Map(), messages = [];
  const sender = { mainFrame: {}, isDestroyed: () => false, send: (...args) => messages.push(args) };
  const event = { sender, senderFrame: sender.mainFrame };
  const h = harness({ currentVersion: "1.0.0+installed" });
  const source = path.resolve(__dirname, "../../apps/desktop/main/src/settings-ipc.cjs");
  const localRequire = createRequire(source), module = { exports: {} };
  vm.runInNewContext(await fs.readFile(source, "utf8"), { module, require: name => name === "electron" ? {
    app: { getPath: () => directory, getVersion: () => "1.0.0+installed" }, clipboard: {},
    BrowserWindow: { getAllWindows: () => [{ webContents: sender }], fromWebContents: candidate => candidate === sender ? {} : null },
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
  } : localRequire(name) });
  module.exports.registerSettingsIpc({ updateChecker: h.checker,
    syncCoordinator: new Proxy({}, { get() { throw new Error("Update checking accessed synchronization"); } }) });
  const get = handlers.get("docnest:settings:get"), perform = handlers.get("docnest:settings:perform");
  assert.equal((await get()).updates.status, "notChecked"); assert.equal(h.calls(), 0);
  assert.equal((await perform(event, { type: "checkForUpdates" })).updates.status, "available");
  assert.equal(messages[0][0], "docnest:settings:updates-changed"); assert.equal(messages[0][1].status, "checking");
  assert.equal((await get()).updates.currentVersion, "1.0.0+installed");
  await perform(event, { type: "downloadUpdate" }); assert.equal(h.opened.length, 1);
  await perform(event, { type: "openReleaseNotes" }); assert.equal(h.opened.length, 2);
  await assert.rejects(perform(event, { type: "downloadUpdate", url: "https://evil.example" }));
  await assert.rejects(perform({ sender, senderFrame: {} }, { type: "downloadUpdate" }));
  await assert.rejects(perform({ sender: {} }, { type: "checkForUpdates" }));
  for (let i = 0; i < 10; i++) await get(); assert.equal(h.calls(), 1);
});

test("preload update subscription strips Electron events and removes its exact listener", async () => {
  const fs = require("node:fs/promises"), path = require("node:path"), vm = require("node:vm");
  let api; const events = new Map();
  vm.runInNewContext(await fs.readFile(path.resolve(__dirname, "../../apps/desktop/preload/src/preload.cjs"), "utf8"), { require: () => ({
    contextBridge: { exposeInMainWorld: (_name, value) => { api = value; } },
    ipcRenderer: { on: (channel, listener) => events.set(channel, listener), removeListener: (channel, listener) => { assert.equal(events.get(channel), listener); events.delete(channel); } },
  }) });
  const received = []; const dispose = api.settings.subscribeUpdates((...args) => received.push(args));
  const snapshot = { status: "checking" }; events.get("docnest:settings:updates-changed")({ privileged: true }, snapshot);
  assert.deepEqual(received, [[snapshot]]); dispose(); assert.equal(events.size, 0);
});
