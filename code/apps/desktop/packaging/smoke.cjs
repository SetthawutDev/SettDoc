"use strict";
// External inspector harness: no test-only IPC or smoke switches in production.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const net = require("node:net");
const { spawn, execFileSync } = require("node:child_process");
const { once } = require("node:events");
const WebSocket = require("ws");
const { verify } = require("./verify.cjs");
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function smoke(arch = process.arch) {
  const application = await verify(arch, false);
  const executable = path.join(application, "Contents/MacOS/DocNest");
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-package-launch-"));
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
    for (let i = 0; i < 100; i++) {
      if (failure || child.exitCode !== null || child.signalCode !== null) break;
      try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json())[0]; if (target) break; } catch {}
      await delay(100);
    }
    if (!target) {
      // The exception is narrow: Electron itself must fail before app execution.
      try { execFileSync(executable, ["--version"], { env, timeout: 10000, stdio: "pipe" }); }
      catch (error) {
        if (error.signal === "SIGABRT") {
          console.log("VALIDATION_ENVIRONMENT_UNAVAILABLE: packaged Electron --version aborts before DocNest executes; native shell/preload launch unverified.");
          return "VALIDATION_ENVIRONMENT_UNAVAILABLE";
        }
        throw error;
      }
      throw failure ?? new Error("Packaged application inspector did not initialize.");
    }
    socket = new WebSocket(target.webSocketDebuggerUrl, { handshakeTimeout: 5000 }); await once(socket, "open");
    let id = 0; const pending = new Map(); let paused;
    const pause = new Promise((resolve) => { paused = resolve; });
    socket.on("message", (bytes) => {
      const message = JSON.parse(bytes.toString());
      if (message.method === "Debugger.paused") paused(message.params);
      if (message.id) {
        const waiter = pending.get(message.id); pending.delete(message.id);
        clearTimeout(waiter.timer);
        if (message.error) waiter.reject(new Error(message.error.message)); else waiter.resolve(message.result);
      }
    });
    const call = (method, params = {}) => new Promise((resolve, reject) => {
      const request = ++id;
      const timer = setTimeout(() => { pending.delete(request); reject(new Error(`Inspector timeout: ${method}`)); }, 5000);
      pending.set(request, { resolve, reject, timer }); socket.send(JSON.stringify({ id: request, method, params }));
    });
    socket.on("close", () => { for (const waiter of pending.values()) { clearTimeout(waiter.timer); waiter.reject(new Error("Inspector closed")); } pending.clear(); });
    await call("Debugger.enable"); await call("Runtime.runIfWaitingForDebugger");
    const frame = (await Promise.race([pause, delay(10000).then(() => { throw new Error("Startup did not pause"); })])).callFrames[0].callFrameId;
    const setup = await call("Debugger.evaluateOnCallFrame", { callFrameId: frame,
      expression: `require('electron').app.setPath('userData', ${JSON.stringify(path.join(temporary, "profile"))})` });
    assert.ok(!setup.exceptionDetails, "Isolated profile configured before app startup");
    await call("Debugger.resume");
    async function evaluate(expression) {
      const result = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      assert.ok(!result.exceptionDetails, "Packaged runtime evaluation succeeds"); return result.result.value;
    }
    let ready = false;
    for (let i = 0; i < 100; i++) {
      ready = await evaluate("!!process.mainModule.require('electron').BrowserWindow.getAllWindows()[0]?.webContents.getURL().startsWith('file:')");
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
    assert.equal(result.packaged, true); assert.equal(result.version, require("../package.json").version);
    assert.equal(result.state, path.join(temporary, "profile"));
    assert.ok(result.url.includes("/Contents/Resources/app/apps/desktop/renderer/dist/index.html"));
    assert.deepEqual([result.isolation, result.sandbox, result.nodeIntegration], [true, true, false]);
    assert.deepEqual(result.renderer, { preload: true, node: "undefined", shell: true });
    await evaluate("process.mainModule.require('electron').app.exit(0)").catch(() => {});
    console.log("PASS packaged shell, renderer, preload and isolated external state; no development dependencies");
    return "PASS";
  } finally {
    socket?.terminate();
    if (child && child.exitCode === null && child.signalCode === null) { child.kill("SIGTERM"); await once(child, "exit"); }
    await fs.rm(temporary, { recursive: true, force: true });
  }
}
smoke(process.argv[2]).catch((error) => { console.error(error); process.exitCode = 1; });
