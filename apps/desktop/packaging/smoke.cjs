/*
 * Purpose: Exercises the packaged application and CLI in isolated profiles without touching normal user state.
 * Used by:
 *   - apps/desktop/packaging/upgrade.cjs
 */
"use strict";
// External inspector harness: no test-only IPC or smoke switches in production.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const net = require("node:net");
const { spawn, spawnSync } = require("node:child_process");
const { once } = require("node:events");
const WebSocket = require("ws");
const { verify } = require("./verify.cjs");
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Release the opened resource on both success and failure; inspection errors must not leave a
// descriptor owned by a later operation.
async function smoke(arch = process.arch, options = {}) {
  const application = options.application ?? await verify(arch, false);
  const expectedVersion = options.expectedVersion ?? require("../package.json").version;
  const executable = path.join(application, "Contents/MacOS/SettDoc");
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-package-launch-"));
  const profile = options.profile ?? path.join(temporary, "profile");
  // Synthetic empty state lets the installed CLI query the live desktop profile.
  const { defaultSettings } = require(path.join(application, "Contents/Resources/app/packages/storage/src/settings-repository.cjs"));
  if (!options.profile) {
    await fs.mkdir(profile);
    await fs.writeFile(path.join(profile, "settings.json"), JSON.stringify(defaultSettings()));
  }
  let child, socket;
  try {
    const server = net.createServer(); server.listen(0, "127.0.0.1"); await once(server, "listening");
    const port = server.address().port; await new Promise((resolve) => server.close(resolve));
    // Clear compiler/dev-server variables; the generated app contains all runtime code.
    const env = { PATH: "/usr/bin:/bin", HOME: temporary, TMPDIR: temporary };
    child = spawn(executable, [`--inspect-brk=127.0.0.1:${port}`], { env, stdio: "ignore" });
    let failure;
    child.on("error", (error) => { failure = error; });
    let target;
    for (let i = 0; i < 300; i++) {
      if (failure || child.exitCode !== null || child.signalCode !== null) break;
      try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json())[0]; if (target) break; } catch {}
      await delay(100);
    }
    // A bare installed executable --version can start desktop main. Never use it
    // as a fallback: HOME does not isolate Electron's macOS application profile.
    if (!target) throw failure ?? new Error("Packaged application inspector did not initialize within 30 seconds; GUI startup is unverified.");
    socket = new WebSocket(target.webSocketDebuggerUrl, { handshakeTimeout: 5000 }); await once(socket, "open");
    let id = 0; const pending = new Map(); let paused;
    const pause = new Promise((resolve) => { paused = resolve; });
    socket.on("message", (bytes) => {
      const message = JSON.parse(bytes.toString());
      if (message.method === "Debugger.paused") paused(message.params);
      if (message.id) {
        const waiter = pending.get(message.id); pending.delete(message.id);
        clearTimeout(waiter.timer);
        if (message.error) waiter.reject(new Error(`${waiter.method}: ${message.error.message}`)); else waiter.resolve(message.result);
      }
    });
    const call = (method, params = {}) => new Promise((resolve, reject) => {
      const request = ++id;
      const timer = setTimeout(() => { pending.delete(request); reject(new Error(`Inspector timeout: ${method}`)); }, 5000);
      pending.set(request, { resolve, reject, timer, method }); socket.send(JSON.stringify({ id: request, method, params }));
    });
    socket.on("close", () => { for (const waiter of pending.values()) { clearTimeout(waiter.timer); waiter.reject(new Error("Inspector closed")); } pending.clear(); });
    await call("Debugger.enable"); await call("Runtime.runIfWaitingForDebugger");
    const frame = (await Promise.race([pause, delay(10000).then(() => { throw new Error("Startup did not pause"); })])).callFrames[0].callFrameId;
    const setup = await call("Debugger.evaluateOnCallFrame", { callFrameId: frame,
      expression: `(() => { const app = require('electron').app;
        const defaultProfileMatches = app.getPath('userData') === require('node:path').join(app.getPath('appData'), 'SettDoc');
        app.setPath('userData', ${JSON.stringify(profile)}); return defaultProfileMatches; })()` });
    assert.ok(!setup.exceptionDetails, "Isolated profile configured before app startup");
    assert.equal(setup.result.value, true, "Initial Electron profile follows SettDoc metadata");
    await call("Debugger.resume");
    async function evaluate(expression) {
      // Poll retained state rather than asking the inspector to await a cross-
      // process renderer promise (which it can report as "Promise was collected").
      const begin = await call("Runtime.evaluate", { expression: `globalThis.__docnestPackageSmokeValue = {done:false};
        Promise.resolve().then(() => (${expression})).then(
          value => { globalThis.__docnestPackageSmokeValue = {done:true,value}; },
          () => { globalThis.__docnestPackageSmokeValue = {done:true,failed:true}; }); undefined`, returnByValue: true });
      assert.ok(!begin.exceptionDetails, "Packaged runtime evaluation starts");
      for (let i = 0; i < 100; i++) {
        const result = await call("Runtime.evaluate", { expression: "globalThis.__docnestPackageSmokeValue", returnByValue: true });
        assert.ok(!result.exceptionDetails, "Packaged runtime evaluation succeeds");
        if (result.result.value?.done) {
          assert.ok(!result.result.value.failed, "Packaged asynchronous evaluation succeeds");
          return result.result.value.value;
        }
        await delay(100);
      }
      throw new Error("Packaged asynchronous evaluation did not finish.");
    }
    let ready = false;
    for (let i = 0; i < 100; i++) {
      ready = await evaluate("(() => { const view = process.mainModule.require('electron').BrowserWindow.getAllWindows()[0]?.webContents; return !!view?.getURL().startsWith('file:') && !view.isLoading(); })()");
      if (ready) break; await delay(100);
    }
    assert.ok(ready, "Packaged renderer initialized without dev server");
    const result = await evaluate(`(async () => {
      const {app, BrowserWindow} = process.mainModule.require('electron');
      const window = BrowserWindow.getAllWindows()[0];
      const preferences = window.webContents.getLastWebPreferences();
      const renderer = await window.webContents.executeJavaScript("({preload: typeof window.docnest?.settings?.getSnapshot === 'function', node: typeof require, shell: document.getElementById('root').children.length > 0})");
      return {packaged:app.isPackaged, version:app.getVersion(), state:app.getPath('userData'), url:window.webContents.getURL(), isolation:preferences.contextIsolation, sandbox:preferences.sandbox, nodeIntegration:preferences.nodeIntegration, renderer};
    })()`);
    assert.equal(await evaluate("process.mainModule.require('electron').app.getName()"), "SettDoc");
    assert.equal(await evaluate("process.mainModule.require('electron').BrowserWindow.getAllWindows()[0].getTitle()"), "SettDoc");
    assert.equal(result.packaged, true); assert.equal(result.version, expectedVersion);
    assert.equal(result.state, profile);
    assert.ok(result.url.includes("/Contents/Resources/app/apps/desktop/renderer/dist/index.html"));
    assert.deepEqual([result.isolation, result.sandbox, result.nodeIntegration], [true, true, false]);
    assert.deepEqual(result.renderer, { preload: true, node: "undefined", shell: true });
    // Exercise real navigation and live version metadata using only the isolated profile.
    const renderer = (script) => evaluate(`process.mainModule.require('electron').BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(${JSON.stringify(script)})`);
    async function waitForRenderer(script, label) {
      for (let i = 0; i < 100; i++) {
        if (await renderer(script)) return;
        await delay(100);
      }
      throw new Error(`Packaged renderer did not load ${label}`);
    }
    await waitForRenderer("!!document.querySelector('button[aria-label=\"Settings\"]')", "Dashboard");
    await renderer("document.querySelector('button[aria-label=\"Settings\"]').click(); true");
    await waitForRenderer(`Array.from(document.querySelectorAll('dt')).some(node => node.textContent === 'Current version' && node.nextElementSibling?.textContent === ${JSON.stringify(expectedVersion)})`, "Settings and application version");
    const settingsBefore = await fs.readFile(path.join(profile, "settings.json"));
    const windowsBefore = await evaluate("process.mainModule.require('electron').BrowserWindow.getAllWindows().map(window => window.id)");
    const query = spawnSync(path.join(application, "Contents/Resources/bin/settdoc"), ["--state-dir", profile, "projects", "--json"], { env, cwd: temporary, timeout: 30000, killSignal: "SIGKILL" });
    assert.ifError(query.error); assert.equal(query.status, 0, query.stderr?.toString());
    assert.equal(query.stderr.length, 0, query.stderr.toString());
    const envelope = JSON.parse(query.stdout);
    assert.equal(envelope.ok, true);
    assert.deepEqual(envelope.data.projects.map(project => project.projectId), options.expectedProjectIds ?? []);
    assert.deepEqual(envelope.profile, { selection: "explicit", stateDirectory: await fs.realpath(profile) });
    assert.deepEqual(await fs.readFile(path.join(profile, "settings.json")), settingsBefore);
    assert.deepEqual(await evaluate("process.mainModule.require('electron').BrowserWindow.getAllWindows().map(window => window.id)"), windowsBefore);
    const exited = once(child, "exit");
    await evaluate("(() => { process.mainModule.require('electron').app.quit(); return true; })()");
    await renderer("window.docnest.lifecycle.perform({type:'quitAndStopSyncing'}); true").catch(() => {});
    // Node waits for an attached inspector to disconnect during normal shutdown.
    socket.close();
    const [code, signal] = await Promise.race([exited, delay(15000).then(() => { throw new Error("Packaged normal quit did not finish"); })]);
    assert.equal(code, 0); assert.equal(signal, null);
    console.log("PASS packaged Dashboard, Settings/version, preload, isolated external state and normal quit; CLI query coexists with running desktop without extra windows or settings writes");
    return "PASS";
  } finally {
    socket?.terminate();
    if (child && child.exitCode === null && child.signalCode === null) {
      const closed = once(child, "exit");
      const force = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); }, 3000);
      child.kill("SIGTERM");
      try { await closed; } finally { clearTimeout(force); }
    }
    await fs.rm(temporary, { recursive: true, force: true });
  }
}
module.exports = { smoke };
if (require.main === module) smoke(process.argv[2]).catch((error) => { console.error(error); process.exitCode = 1; });
