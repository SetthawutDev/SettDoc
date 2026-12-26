/*
 * Purpose: Supports r05 sync ui verification using synthetic inputs and explicit test boundaries.
 * Used by:
 *   No direct maintained consumer identified.
 */
"use strict";
// Isolated Electron renderer QA: no production preload, main services, or Notion.
const { app, BrowserWindow, nativeTheme } = require("electron");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { build } = require("../../apps/desktop/renderer/node_modules/esbuild");
let temporary, win;
const timeout = setTimeout(() => app.exit(1), 60000);
(async () => {
  temporary = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-r05-ui-"));
  app.setPath("userData", path.join(temporary, "profile"));
  await build({ entryPoints: [path.join(__dirname, "r05-sync-ui-fixture.tsx")], bundle: true, outfile: path.join(temporary, "fixture.js"), jsx: "automatic",
    nodePaths: [path.resolve(__dirname, "../../apps/desktop/renderer/node_modules")], define: { "process.env.NODE_ENV": '"production"' } });
  await fs.writeFile(path.join(temporary, "index.html"), '<!doctype html><link rel="stylesheet" href="fixture.css"><div id="root"></div><script src="fixture.js"></script>');
  await app.whenReady();
  win = new BrowserWindow({ show: false, width: 1200, height: 800, useContentSize: true,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false } });
  const errors = [];
  win.webContents.on("console-message", details => { if (details.level === "error") errors.push(details.message); });
  const evaluate = fn => win.webContents.executeJavaScript(`(${fn.toString()})()`);
  for (const scheme of ["light", "dark"]) for (const width of [1200, 760, 390]) for (const variant of ["running", "paused", "unavailable"]) {
    nativeTheme.themeSource = scheme; win.setContentSize(width, 800);
    await win.loadFile(path.join(temporary, "index.html"));
    // Apply after loading, when the renderer target exists.
    if (!win.webContents.debugger.isAttached()) win.webContents.debugger.attach("1.3");
    await win.webContents.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
    await win.webContents.executeJavaScript(`globalThis.syncUiQa.setVariant(${JSON.stringify(variant)})`);
    await evaluate(async () => { for (let n = 0; n < 4; n++) await new Promise(requestAnimationFrame); });
    assert.equal(await evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${scheme} ${width} overflow`);
    await evaluate(() => document.querySelector('.dn-sync-schedule__trigger').click());
    const panel = await evaluate(() => { const p = document.querySelector('[aria-label="Sync Schedule"]'), r = p.getBoundingClientRect();
      return { left: r.left, right: r.right, width: innerWidth, focused: document.activeElement === p }; });
    assert.ok(panel.left >= 0 && panel.right <= panel.width + 1, `${scheme} ${width} schedule panel bounds`);
    assert.equal(panel.focused, true);
    const control = await evaluate(() => {
      const p = document.querySelector('[aria-label="Sync Schedule"]'), s = p.querySelector('[role="switch"]');
      return { checked: s.getAttribute("aria-checked"), disabled: s.disabled,
        badge: p.querySelector('.dn-sync-schedule__badge').textContent,
        rows: [...p.querySelectorAll('.dn-sync-schedule__row .dn-sync-schedule__time')].map(r => r.textContent),
        animated: getComputedStyle(p.querySelector('.dn-sync-schedule__control-icon svg')).animationName };
    });
    assert.equal(control.checked, String(variant === "running"));
    assert.equal(control.disabled, variant === "unavailable");
    assert.equal(control.badge, { running: "Active", paused: "Paused", unavailable: "Unavailable" }[variant]);
    assert.equal(control.animated, "none");
    if (variant === "unavailable") assert.deepEqual(control.rows, ["—", "—", "—"]);
    if (variant === "paused") assert.deepEqual(control.rows, ["On Hold", "On Hold", "On Hold"]);
    assert.equal(await evaluate(() => {
      const p = document.querySelector('[aria-label="Sync Schedule"]'), r = p.getBoundingClientRect();
      return p.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }), true, "popover is visible above Dashboard content");
    win.webContents.sendInputEvent({ type: "keyDown", keyCode: "Tab" }); win.webContents.sendInputEvent({ type: "keyUp", keyCode: "Tab" });
    await evaluate(async () => { await new Promise(requestAnimationFrame); });
    const keyboardFocus = await evaluate(() => {
      const s = document.querySelector('[role="switch"]');
      const target = s.disabled ? document.querySelector('.dn-sync-schedule__context button') : s;
      const style = getComputedStyle(target);
      return { focused: document.activeElement === target, outline: style.outlineStyle, width: parseFloat(style.outlineWidth) };
    });
    assert.equal(keyboardFocus.focused, true);
    assert.equal(keyboardFocus.outline, "solid");
    assert.ok(keyboardFocus.width >= 2, "visible keyboard focus ring");
    await evaluate(() => document.querySelector('[aria-label="Sync Schedule"]').focus());
    if (width === 1200 || (scheme === "dark" && width === 390)) {
      await evaluate(async () => { for (let n = 0; n < 4; n++) await new Promise(requestAnimationFrame); });
      await new Promise(resolve => setTimeout(resolve, 150));
      const screenshot = await win.webContents.capturePage();
      await fs.writeFile(path.join(temporary, `${scheme}-${width}-${variant}.png`), screenshot.toPNG());
    }
    if (variant !== "unavailable") {
      await evaluate(() => document.querySelector('[role="switch"]').click());
      await evaluate(async () => { for (let n = 0; n < 4; n++) await new Promise(requestAnimationFrame); });
      assert.equal(await evaluate(() => document.querySelector('[role="switch"]').getAttribute('aria-checked')), String(variant !== "running"));
    }
    win.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" }); win.webContents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
    await evaluate(async () => { await new Promise(requestAnimationFrame); });
    assert.equal(await evaluate(() => document.activeElement === document.querySelector('.dn-sync-schedule__trigger')), true);
    await evaluate(() => document.querySelector('[aria-label="Choose sync mode"]').click());
    const menu = await evaluate(() => { const p = document.querySelector('[role="menu"]'), r = p.getBoundingClientRect();
      return { left: r.left, right: r.right, bottom: r.bottom, width: innerWidth, height: innerHeight, focused: p.contains(document.activeElement) }; });
    assert.ok(menu.left >= 0 && menu.right <= menu.width + 1 && menu.bottom <= menu.height + 1, `${scheme} ${width} mode menu bounds`);
    assert.equal(menu.focused, true);
    console.log(`PASS ${scheme} ${width} ${variant}: schedule bounds, switch state/action, menu and focus`);
  }
  await win.webContents.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await evaluate(() => globalThis.syncUiQa.setActive());
  await evaluate(async () => { for (let n = 0; n < 4; n++) await new Promise(requestAnimationFrame); });
  assert.equal(await evaluate(() => getComputedStyle(document.querySelector('.dn-sync-schedule__icon')).animationName), "none");
  assert.equal(await evaluate(() => getComputedStyle(document.querySelector('.dn-sync-schedule__trigger')).transitionDuration), "0s");
  assert.deepEqual(errors, []);
  console.log("PASS reduced motion and no renderer errors");
  console.log(`Visual artifacts: ${temporary}`);
})().then(() => { win?.destroy(); clearTimeout(timeout); app.exit(0); }).catch(error => { console.error(error); win?.destroy(); clearTimeout(timeout); app.exit(1); });
