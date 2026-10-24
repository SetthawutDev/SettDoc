"use strict";

// Local-only macOS packaged smoke probe. No user data or Notion credentials are accessed.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const { spawn } = require("node:child_process");
const { findApp } = require("./verify-package.cjs");

function pause(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function availablePort() {
  const listener = net.createServer();
  await new Promise((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", resolve);
  });
  const port = listener.address().port;
  await new Promise((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function evaluatePage(webSocketUrl) {
  const client = new WebSocket(webSocketUrl);
  try {
    await new Promise((resolve, reject) => {
      client.addEventListener("open", resolve, { once: true });
      client.addEventListener("error", reject, { once: true });
    });
    const result = await new Promise((resolve, reject) => {
      const deadline = setTimeout(() => reject(new Error("DevTools runtime probe timed out.")), 3000);
      client.addEventListener("message", (event) => {
        let message;
        try { message = JSON.parse(event.data); } catch { return; }
        if (message.id !== 1) return;
        clearTimeout(deadline);
        if (message.error) reject(new Error(JSON.stringify(message.error)));
        else resolve(message.result.result.value);
      });
      client.send(JSON.stringify({
        id: 1,
        method: "Runtime.evaluate",
        params: {
          expression: "({title: document.title, url: location.href, preload: typeof window.docnest, dashboard: !!document.querySelector('#root'), text: document.body.innerText.slice(0, 300)})",
          returnByValue: true
        }
      }));
    });
    return result;
  } finally {
    client.close();
  }
}

async function packagedGuiSmoke() {
  if (process.platform !== "darwin") throw new Error("Packaged GUI smoke requires macOS.");
  if (typeof WebSocket !== "function") throw new Error("Node.js 22+ WebSocket is required.");
  const app = await findApp();
  const binary = path.join(app, "Contents/MacOS/DocNest");
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-gui-smoke-"));
  const port = await availablePort();
  let stderr = "";
  let exit = null;
  const child = spawn(binary, [
    "--remote-debugging-address=127.0.0.1",
    "--remote-debugging-port=" + port
  ], {
    env: { ...process.env, HOME: home, DOCNEST_RENDERER_URL: "http://127.0.0.1:9" },
    stdio: ["ignore", "pipe", "pipe"]
  });
  child.stderr.on("data", (data) => { stderr = (stderr + data.toString("utf8")).slice(-2500); });
  child.once("exit", (code, signal) => { exit = { code, signal }; });
  try {
    let verified = false;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      if (exit) throw new Error("Packaged Electron exited early: " + JSON.stringify(exit) + "\n" + stderr);
      try {
        const response = await fetch("http://127.0.0.1:" + port + "/json/list");
        if (response.ok) {
          const targets = await response.json();
          const page = targets.find((target) => target.type === "page" && /^file:/.test(target.url));
          if (page?.webSocketDebuggerUrl) {
            const probe = await evaluatePage(page.webSocketDebuggerUrl);
            if (probe && probe.url.startsWith("file:") && probe.preload === "object"
              && probe.dashboard && probe.text.trim()) {
              verified = true;
              console.log("PASS: packaged GUI loads local renderer and isolated preload bridge.");
              break;
            }
          }
        }
      } catch {
        // The main process and renderer may still be starting.
      }
      await pause(500);
    }
    assert.ok(verified, "Packaged GUI did not expose a loaded local renderer and preload API.\n" + stderr);
  } finally {
    if (exit === null) child.kill("SIGTERM");
    await Promise.race([
      new Promise((resolve) => child.once("exit", resolve)),
      pause(2000)
    ]);
    if (exit === null) child.kill("SIGKILL");
    await fs.rm(home, { recursive: true, force: true });
  }
}

if (require.main === module) {
  packagedGuiSmoke().catch((error) => { console.error(error); process.exitCode = 1; });
}
module.exports = { packagedGuiSmoke, availablePort };