/*
 * Purpose: Owns the desktop window, renderer loading, theme changes, and hide-versus-quit behavior.
 * Used by:
 *   - apps/desktop/main/src/app-lifecycle.cjs
 *   - tests/integration/desktop-packaging.test.cjs
 */
"use strict";
const path = require("node:path");

function createMainWindowOwner({ BrowserWindow, nativeTheme, platform = process.platform, isPackaged = false, canClose = () => false, title, rendererUrl = process.env.DOCNEST_RENDERER_URL }) {
  let window;
  const available = () => Boolean(window && !window.isDestroyed());
  // Chromium's system color scheme also drives renderer CSS and native chrome.
  const background = () => nativeTheme?.shouldUseDarkColors ? "#121316" : "#f5f6f8";
  const updateAppearance = () => { if (available()) window.setBackgroundColor(background()); };
  if (nativeTheme) {
    nativeTheme.themeSource = "system";
    nativeTheme.on("updated", updateAppearance);
  }
  function create() {
    if (available()) return window;
    window = new BrowserWindow({
      width: 1200, height: 800, show: false,
      ...(title ? { title } : {}),
      minWidth: 760, minHeight: 600,
      backgroundColor: background(),
      webPreferences: {
        preload: path.join(__dirname, "../../preload/src/preload.cjs"),
        contextIsolation: true, nodeIntegration: false, sandbox: true,
      },
    });
    const current = window;
    if (title) current.on("page-title-updated", (event) => event.preventDefault());
    current.on("close", (event) => {
      if (platform === "darwin" && !canClose()) { event.preventDefault(); current.hide(); }
    });
    current.on("closed", () => { if (window === current) window = undefined; });
    if (!isPackaged && rendererUrl) void current.loadURL(rendererUrl);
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
    dispose: () => nativeTheme?.removeListener("updated", updateAppearance),
  };
}
module.exports = { createMainWindowOwner };
