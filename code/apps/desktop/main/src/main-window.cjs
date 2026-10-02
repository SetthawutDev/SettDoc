"use strict";
const path = require("node:path");

function createMainWindowOwner({ BrowserWindow, platform = process.platform, canClose = () => false, rendererUrl = process.env.DOCNEST_RENDERER_URL }) {
  let window;
  const available = () => Boolean(window && !window.isDestroyed());
  function create() {
    if (available()) return window;
    window = new BrowserWindow({
      width: 1200, height: 800, show: false,
      webPreferences: {
        preload: path.join(__dirname, "../../preload/src/preload.cjs"),
        contextIsolation: true, nodeIntegration: false, sandbox: true,
      },
    });
    const current = window;
    current.on("close", (event) => {
      if (platform === "darwin" && !canClose()) { event.preventDefault(); current.hide(); }
    });
    current.on("closed", () => { if (window === current) window = undefined; });
    if (rendererUrl) void current.loadURL(rendererUrl);
    else void current.loadFile(path.join(__dirname, "../../renderer/dist/index.html"));
    return current;
  }
  function show() {
    const current = create();
    if (current.isMinimized()) current.restore();
    current.show();
    current.focus();
    return current;
  }
  return {
    create, show, focus: show, restore: show, available,
    hide: () => { if (available()) window.hide(); },
    get: () => available() ? window : null,
  };
}
module.exports = { createMainWindowOwner };
