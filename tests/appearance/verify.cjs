/*
 * Purpose: Supports verify verification using synthetic inputs and explicit test boundaries.
 * Used by:
 *   No direct maintained consumer identified.
 */
"use strict";
// Run with the repository Electron binary. Uses synthetic fixtures and a temporary
// profile; never initializes DocNest services, credentials, or the project registry.
const { app, BrowserWindow, nativeTheme } = require("electron");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const renderer = path.resolve(__dirname, "../../apps/desktop/renderer");
const { build } = require(path.join(renderer, "node_modules/esbuild"));
const surfaces = process.argv.length > 2 ? process.argv.slice(2) : ["foundation", "dashboard", "project-details", "settings", "add-project", "add-project-validating", "add-project-cooldown", "remove-project", "change-storage", "quit-confirmation", "detailed-progress"];
let temporary, window;
const timeout = setTimeout(() => { console.error("Appearance validation timed out"); app.exit(1); }, 60000);
(async () => {
  temporary = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-appearance-"));
  app.setPath("userData", path.join(temporary, "profile"));
  await build({ entryPoints: [path.join(__dirname, "fixtures.tsx")], bundle: true,
    outfile: path.join(temporary, "fixture.js"), jsx: "automatic", nodePaths: [path.join(renderer, "node_modules")],
    define: { "process.env.NODE_ENV": '"production"' } });
  await fs.writeFile(path.join(temporary, "index.html"), '<!doctype html><meta name="color-scheme" content="light dark"><link rel="stylesheet" href="fixture.css"><div id="root"></div><script src="fixture.js"></script>');
  await app.whenReady();
  window = new BrowserWindow({ width: 760, height: 572, useContentSize: true, show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false } });
  const evaluate = (fn) => window.webContents.executeJavaScript(`(${fn.toString()})()`);
  for (const scheme of ["light", "dark"]) {
    nativeTheme.themeSource = scheme; // Test-only app override; never changes macOS.
    for (const surface of surfaces) {
      await window.loadFile(path.join(temporary, "index.html"), { query: { surface } });
      const result = await evaluate(async () => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const style = getComputedStyle(document.body);
        const dialog = document.querySelector('[role="dialog"]');
        const buttons = [...document.querySelectorAll("button")];
        return { background: style.backgroundColor, color: style.color,
          text: document.body.innerText, darkOverrides: document.querySelectorAll('[data-theme="dark"]').length,
          overflow: document.documentElement.scrollWidth > innerWidth,
          clippedButtons: buttons.filter((b) => { const r = b.getBoundingClientRect(); return r.left < 0 || r.right > innerWidth + 1; }).map((b) => b.textContent),
          dialog: dialog && { height: dialog.getBoundingClientRect().height, maximum: innerHeight - 32,
            scroll: getComputedStyle(dialog).overflowY,
            pseudo: getComputedStyle(dialog.querySelector("h2"), "::before").content },
          path: [...document.querySelectorAll(".dn-path-row__value")].every((p) => p.title === p.textContent && getComputedStyle(p).textOverflow === "ellipsis") };
      });
      assert.equal(result.background, scheme === "light" ? "rgb(245, 246, 248)" : "rgb(18, 19, 22)", `${surface} ${scheme} background`);
      assert.ok(result.text.length > 20, `${surface} renders`);
      assert.equal(result.darkOverrides, 0, `${surface} does not force Dark`);
      assert.equal(result.overflow, false, `${surface} horizontal overflow`);
      assert.deepEqual(result.clippedButtons, [], `${surface} reachable actions`);
      assert.equal(result.path, true, `${surface} safe path truncation`);
      if (result.dialog) {
        assert.ok(result.dialog.height <= result.dialog.maximum + 1, `${surface} dialog fits`);
        assert.equal(result.dialog.scroll, "auto", `${surface} dialog scrolls`);
        assert.ok(["none", "normal"].includes(result.dialog.pseudo), `${surface} no fake controls`);
        await evaluate(() => { const d = document.querySelector('[role="dialog"]'); d.scrollTop = d.scrollHeight; });
        assert.equal(await evaluate(() => [...document.querySelectorAll('.dn-dialog-shell__actions button')].every((b) => b.getBoundingClientRect().bottom <= innerHeight)), true, `${surface} footer reachable after scrolling`);
      }
      if (surface === "foundation") {
        const checks = await evaluate(() => {
          const rgb = (value) => value.match(/[\d.]+/g).slice(0, 3).map(Number);
          const lum = (value) => rgb(value).map((v) => v / 255).map((v) => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
          const contrast = (a, b) => (Math.max(lum(a), lum(b)) + .05) / (Math.min(lum(a), lum(b)) + .05);
          const controls = [...document.querySelectorAll('.dn-button, .dn-status-badge')];
          const button = controls[0]; button.focus();
          return { contrasts: controls.map((c) => { const s = getComputedStyle(c); return [c.textContent, contrast(s.color, s.backgroundColor)]; }),
            focus: getComputedStyle(button).outlineWidth,
            disabled: document.querySelector('button:disabled').disabled,
            progress: getComputedStyle(document.querySelector('progress')).accentColor,
            tones: [...document.querySelectorAll('.dn-callout')].map((c) => c.dataset.tone) };
        });
        for (const [text, ratio] of checks.contrasts) assert.ok(ratio >= 4.5, `${scheme} ${text} contrast ${ratio}`);
        assert.equal(checks.focus, "2px"); assert.equal(checks.disabled, true);
        assert.notEqual(checks.progress, "auto"); assert.deepEqual(checks.tones, ["neutral", "attention", "error"]);
      }
      console.log(`PASS ${scheme}: ${surface}`);
      if (process.env.DOCNEST_APPEARANCE_CAPTURES) {
        await fs.mkdir(process.env.DOCNEST_APPEARANCE_CAPTURES, { recursive: true });
        await fs.writeFile(path.join(process.env.DOCNEST_APPEARANCE_CAPTURES, `${scheme}-${surface}.png`), (await window.webContents.capturePage()).toPNG());
      }
    }
  }
  // Appearance changes update an already-mounted production component tree.
  await window.loadFile(path.join(temporary, "index.html"), { query: { surface: "foundation" } });
  await evaluate(() => { globalThis.originalRoot = document.querySelector(".dn-panel"); });
  for (const scheme of ["light", "dark", "light"]) {
    nativeTheme.themeSource = scheme;
    const changed = await evaluate(async () => {
      for (let i = 0; i < 10; i++) await new Promise((resolve) => requestAnimationFrame(resolve));
      return { background: getComputedStyle(document.body).backgroundColor, same: globalThis.originalRoot === document.querySelector('.dn-panel') };
    });
    assert.equal(changed.same, true);
    assert.equal(changed.background, scheme === "light" ? "rgb(245, 246, 248)" : "rgb(18, 19, 22)");
  }
  await evaluate(() => { document.querySelector('.dn-panel').setAttribute('data-theme', 'dark'); });
  assert.equal(await evaluate(() => getComputedStyle(document.querySelector('.dn-panel')).backgroundColor), "rgb(31, 32, 38)", "review Dark calibration override");
  console.log("PASS runtime appearance updates without remount; review calibration stays Dark");
})().then(async () => {
  nativeTheme.themeSource = "system"; window?.destroy(); clearTimeout(timeout);
  await fs.rm(temporary, { recursive: true, force: true }); app.exit(0);
}).catch(async (error) => {
  console.error(error); nativeTheme.themeSource = "system"; window?.destroy(); clearTimeout(timeout);
  if (temporary) await fs.rm(temporary, { recursive: true, force: true }); app.exit(1);
});
