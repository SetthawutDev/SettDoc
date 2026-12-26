/*
 * Purpose: Supports ui recovery 01 verification using synthetic inputs and explicit test boundaries.
 * Used by:
 *   No direct maintained consumer identified.
 */
"use strict";
const { app, BrowserWindow, nativeTheme } = require("electron");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { build } = require("../../apps/desktop/renderer/node_modules/esbuild");
const output = "/tmp/docnest-task-handoffs/RELEASE-QA-01/UI-RECOVERY-01-evidence/appearance";
const timeout = setTimeout(() => app.exit(1), 90000);
(async () => {
  await fs.mkdir(output, { recursive: true });
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-ui-recovery-01-appearance-"));
  app.setPath("userData", path.join(temporary, "profile"));
  await build({ entryPoints: [path.join(__dirname, "ui-recovery-01-fixture.tsx")], bundle: true, outfile: path.join(temporary, "fixture.js"), jsx: "automatic",
    nodePaths: [path.resolve(__dirname, "../../apps/desktop/renderer/node_modules")], define: { "process.env.NODE_ENV": '"production"' } });
  await fs.writeFile(path.join(temporary, "index.html"), '<!doctype html><link rel="stylesheet" href="fixture.css"><div id="root"></div><script src="fixture.js"></script>');
  await app.whenReady();
  const win = new BrowserWindow({ show: false, width: 1200, height: 900, useContentSize: true, webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false } });
  const errors = [];
  win.webContents.on("console-message", details => { if (details.level === "error") errors.push(details.message); });
  const evaluate = fn => win.webContents.executeJavaScript(`(${fn.toString()})()`);
  await win.loadFile(path.join(temporary, "index.html"));
  win.webContents.debugger.attach("1.3");
  await win.webContents.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
  const measurements = [];
  for (const scheme of ["light", "dark"]) for (const width of [1200, 760, 390]) {
    nativeTheme.themeSource = scheme; win.setContentSize(width, 900);
    for (const screen of ["dashboard", "dashboard-paused", "dashboard-project-paused", "dashboard-both-paused", "dashboard-active-history", "details-active-history", "dashboard-loading", "settings", "settings-loading", "shared-loading", "progress"]) {
      await win.webContents.executeJavaScript(`globalThis.uiIntegrationQa.setScreen(${JSON.stringify(screen)})`);
      await evaluate(async () => { await new Promise(resolve => setTimeout(resolve, 550)); });
      const measurement = await evaluate(() => ({
        overflow: document.documentElement.scrollWidth > innerWidth,
        dashboardSkeletons: document.querySelectorAll(".dn-dashboard-skeleton").length,
        settingsSkeletons: document.querySelectorAll(".dn-settings-skeleton").length,
        reveals: document.querySelectorAll(".dn-page-reveal").length,
        animation: document.querySelector(".dn-page-reveal") ? getComputedStyle(document.querySelector(".dn-page-reveal")).animationName : null,
        dialog: document.querySelector('[role="dialog"]')?.getBoundingClientRect().toJSON(),
      }));
      assert.equal(measurement.overflow, false, `${scheme}/${width}/${screen} overflow`);
      if (screen === "dashboard-loading") assert.equal(measurement.dashboardSkeletons, 2);
      if (screen === "settings-loading") { assert.equal(measurement.settingsSkeletons, 0); assert.equal(await evaluate(() => document.querySelector("h1")?.textContent), "Settings"); }
      if (screen.startsWith("dashboard-") && screen !== "dashboard-loading") {
        assert.equal(await evaluate(() => [...document.querySelectorAll(".dn-dashboard-card")].some(card => card.textContent.includes("Auto Sync paused"))), false);
      }
      if (["dashboard", "settings", "progress"].includes(screen)) assert.equal(measurement.reveals, 1);
      if (measurement.dialog) { assert.ok(measurement.dialog.x >= 0); assert.ok(measurement.dialog.right <= width + 1); }
      if (width !== 390) await fs.writeFile(path.join(output, `${scheme}-${width}-${screen}.png`), (await win.webContents.capturePage()).toPNG());
      measurements.push({ scheme, width, screen, ...measurement });
    }
  }
  const motion = await evaluate(() => { const surface = document.querySelector(".dn-page-reveal"); return surface ? { duration: getComputedStyle(surface).animationDuration, easing: getComputedStyle(surface).animationTimingFunction } : null; });
  await win.webContents.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await win.webContents.executeJavaScript('globalThis.uiIntegrationQa.setScreen("dashboard")');
  await evaluate(async () => { await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); });
  assert.equal(await evaluate(() => getComputedStyle(document.querySelector(".dn-page-reveal")).animationName), "none");
  await win.webContents.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [] });
  win.setContentSize(1200, 900);
  await win.webContents.executeJavaScript('globalThis.uiIntegrationQa.setScreen("app")');
  await evaluate(async () => { await new Promise(resolve => setTimeout(resolve, 500)); });
  await evaluate(() => { const button = [...document.querySelectorAll("button")].find(button => button.textContent === "View Progress"); button.focus(); button.click(); });
  assert.equal(await evaluate(() => Boolean(document.querySelector('[inert][aria-hidden="true"]'))), true);
  await evaluate(async () => { await new Promise(resolve => setTimeout(resolve, 500)); });
  assert.equal(await evaluate(() => document.querySelectorAll('[role="dialog"]').length), 1);
  await evaluate(() => { const dialog = document.querySelector('[role="dialog"]'); dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  assert.equal(await evaluate(() => document.querySelector('[role="dialog"]')), null);
  assert.equal(await evaluate(() => document.activeElement?.textContent), "View Progress");
  assert.deepEqual(errors, []);
  await fs.writeFile(path.join(output, "measurements.json"), JSON.stringify({ cases: measurements, motion, errors, reducedMotion: "passed", overlayAndFocus: "passed" }, null, 2));
  console.log(JSON.stringify({ cases: measurements.length, output, errors, reducedMotion: "passed", overlayAndFocus: "passed" }));
  clearTimeout(timeout); app.exit(0);
})().catch(error => { console.error(error); clearTimeout(timeout); app.exit(1); });
