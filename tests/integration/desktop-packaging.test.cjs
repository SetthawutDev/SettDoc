/*
 * Purpose: Checks desktop packaging behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const { prepareStage, buildHelper, builderConfiguration, stage, architectures, minimumMacOSVersion, cliModules, targetArchitecture } = require("../../apps/desktop/packaging/build.cjs");
const { verifyTree, filesIn, verifySignatures } = require("../../apps/desktop/packaging/verify.cjs");
const { resolvePackagedHelper } = require("../../apps/desktop/main/src/packaged-helper.cjs");
const { createSyncRuntime } = require("../../apps/desktop/main/src/sync-runtime.cjs");
const { createMainWindowOwner } = require("../../apps/desktop/main/src/main-window.cjs");

test("production stage is generated from source and contains closed runtime dependencies", async () => {
  await prepareStage(); await verifyTree(stage);
  const files = await filesIn(stage);
  for (const name of cliModules) assert.ok(files.includes(`apps/cli/src/${name}`));
  assert.ok(files.every((name) => !/node_modules|tests\/|agents\/|views\/|\.env|native\//.test(name)));
  for (const name of ["package-stage", "release", "build/native"]) {
    execFileSync("git", ["check-ignore", `apps/desktop/${name}/fixture`]);
  }
});
test("preview configuration uses stable identity, version and external helper", () => {
  for (const arch of ["arm64", "x64"]) {
    const config = builderConfiguration(arch);
    assert.equal(config.appId, "io.github.setthawutdev.docnest"); assert.equal(config.productName, "SettDoc");
    assert.ok(config.artifactName.includes(require("../../apps/desktop/package.json").version));
    assert.ok(config.extraResources[0].from.includes(`/native/${arch}/`));
    assert.equal(config.extraResources[0].to, "native/docnest-safe-filesystem");
    assert.equal(config.extraResources[1].to, "bin/docnest");
    assert.ok(config.files.includes("apps/cli/src/*.cjs"));
    assert.equal(config.mac.minimumSystemVersion, minimumMacOSVersion);
    assert.equal(typeof config.afterPack, "function");
    assert.equal(config.mac.identity, "-"); assert.equal(config.mac.strictVerify, true);
    assert.equal(config.mac.hardenedRuntime, false); assert.equal(config.mac.notarize, false); assert.equal(config.publish, null);
    assert.deepEqual(config.mac.binaries, ["Contents/Resources/native/docnest-safe-filesystem"]);
  }
  assert.throws(() => targetArchitecture("universal"));
});
test("helpers are executable thin binaries built for both requested architectures", async () => {
  for (const arch of ["arm64", "x64"]) {
    const helper = await buildHelper(arch);
    await fs.access(helper, require("node:fs").constants.X_OK);
    assert.equal(execFileSync("/usr/bin/lipo", ["-archs", helper], { encoding: "utf8" }).trim(), architectures[arch]);
    assert.equal(/\bminos\s+(\S+)/.exec(execFileSync("/usr/bin/otool", ["-l", helper], { encoding: "utf8" }))?.[1], minimumMacOSVersion);
  }
});
test("bundle verification rejects missing seals and tampered resources or native helpers", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-signature-regression-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const app = path.join(root, "Signature Fixture.app"), resources = path.join(app, "Contents/Resources");
  await fs.mkdir(path.join(app, "Contents/MacOS"), { recursive: true });
  await fs.mkdir(path.join(resources, "native"), { recursive: true });
  await fs.writeFile(path.join(app, "Contents/Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
    <plist version="1.0"><dict><key>CFBundleIdentifier</key><string>io.github.setthawutdev.docnest.signature-fixture</string>
    <key>CFBundleExecutable</key><string>SettDoc</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>`);
  const original = await buildHelper(process.arch), helper = path.join(resources, "native/docnest-safe-filesystem");
  await fs.copyFile(original, path.join(app, "Contents/MacOS/SettDoc"));
  await fs.copyFile(original, helper);
  const resource = path.join(resources, "fixture.txt");
  await fs.writeFile(resource, "preserved resource\n");
  await assert.rejects(verifySignatures(app), { code: "ENOENT" });
  for (const target of [helper, app]) execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", target]);
  await verifySignatures(app);
  await fs.writeFile(resource, "tampered resource\n");
  await assert.rejects(verifySignatures(app));
  await fs.writeFile(resource, "preserved resource\n");
  await verifySignatures(app);
  await fs.writeFile(helper, "invalid native helper");
  await assert.rejects(verifySignatures(app));
});
test("CLI stage verification rejects absent dynamically selected services and missing CLI modules", async (t) => {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-cli-stage-"));
  t.after(() => fs.rm(temporary, { recursive: true, force: true }));
  await fs.cp(stage, temporary, { recursive: true });
  await fs.unlink(path.join(temporary, "packages/storage/src/keyword-search.cjs"));
  await assert.rejects(verifyTree(temporary));
  await fs.copyFile(path.join(stage, "packages/storage/src/keyword-search.cjs"), path.join(temporary, "packages/storage/src/keyword-search.cjs"));
  await fs.unlink(path.join(temporary, "apps/cli/src/output.cjs"));
  await assert.rejects(verifyTree(temporary));
});
test("installed helper resolution fails closed without creating development native output", async (t) => {
  const temporary = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "docnest-helper-resolution-")));
  t.after(() => fs.rm(temporary, { recursive: true, force: true }));
  const resources = path.join(temporary, "Resources");
  const stateDirectory = path.join(temporary, "state");
  const runtime = createSyncRuntime({ stateDirectory, isPackaged: true, resourcesPath: resources });
  await assert.rejects(runtime.createMigrationFilesystem(temporary));
  await assert.rejects(fs.access(stateDirectory));
  await assert.rejects(resolvePackagedHelper("relative"));
  await fs.mkdir(path.join(resources, "native"), { recursive: true });
  const helper = path.join(resources, "native/docnest-safe-filesystem");
  await fs.writeFile(helper, "invalid helper", { mode: 0o600 });
  await assert.rejects(resolvePackagedHelper(resources));
  await fs.rm(helper); await fs.symlink(process.execPath, helper);
  await assert.rejects(resolvePackagedHelper(resources));
  await fs.rm(helper); await fs.copyFile(await buildHelper(process.arch), helper); await fs.chmod(helper, 0o755);
  const installed = createSyncRuntime({ stateDirectory, isPackaged: true, resourcesPath: resources });
  const safe = await installed.createMigrationFilesystem(temporary);
  await safe.checkCapabilities();
  assert.equal(safe.helperExecutable, helper);
  await assert.rejects(fs.access(stateDirectory));
});
test("packaged window ignores development URL and retains preload security", () => {
  let options, file;
  class Window {
    constructor(input) { options = input; }
    isDestroyed() { return false; }
    on() {}
    loadURL() { assert.fail("Packaged mode cannot load dev URL"); }
    loadFile(input) { file = input; }
  }
  createMainWindowOwner({ BrowserWindow: Window, isPackaged: true, rendererUrl: "http://localhost:5173" }).create();
  assert.ok(file.endsWith("renderer/dist/index.html"));
  assert.ok(options.webPreferences.preload.endsWith("preload/src/preload.cjs"));
  assert.deepEqual([options.webPreferences.contextIsolation, options.webPreferences.nodeIntegration, options.webPreferences.sandbox], [true, false, true]);
});
