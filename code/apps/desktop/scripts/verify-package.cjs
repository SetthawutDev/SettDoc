"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { MacOSSafeFilesystem } = require("../../../packages/platform-macos/src/safe-filesystem.cjs");
const { createSafeFilesystemCommandExecutor } = require("../../../packages/platform-macos/src/safe-filesystem-command-executor.cjs");
const { resolveNativeHelper } = require("../main/src/packaged-helper.cjs");

const desktopRoot = path.resolve(__dirname, "..");
const stageRoot = path.join(desktopRoot, ".package-stage");
const outputRoot = path.join(desktopRoot, "release");

async function requireRegularFile(file) {
  const st = await fs.lstat(file);
  assert.ok(st.isFile() && !st.isSymbolicLink(), "Expected regular file: " + file);
}

async function findApp() {
  const folders = (await fs.readdir(outputRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && entry.name.startsWith("mac"));
  for (const folder of folders) {
    const candidate = path.join(outputRoot, folder.name, "DocNest.app");
    try { if ((await fs.stat(candidate)).isDirectory()) return candidate; }
    catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  throw new Error("No packaged DocNest.app found in release directory.");
}

function actualArch(file) {
  return execFileSync("/usr/bin/lipo", ["-archs", file], { encoding: "utf8" }).trim().split(/\s+/);
}

async function verifySafeFilesystem(helperPath) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-package-smoke-"));
  try {
    const root = await fs.realpath(temp);
    const safe = new MacOSSafeFilesystem({
      rootPath: root,
      helperExecutable: helperPath,
      executor: createSafeFilesystemCommandExecutor(helperPath)
    });
    await safe.checkCapabilities();
    await fs.writeFile(path.join(root, "draft.md"), "packaged helper smoke test");
    await safe.publishExclusive("draft.md", "published.md");
    assert.equal(await fs.readFile(path.join(root, "published.md"), "utf8"), "packaged helper smoke test");
    await assert.rejects(() => safe.inspectEntry("../outside.md"), "Unsafe relative path must be rejected.");
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
}

async function verifyPackage({ arch = process.arch, format = "app" } = {}) {
  if (process.platform !== "darwin") throw new Error("Package verification requires macOS.");
  assert.ok(["arm64", "x64"].includes(arch), "Unsupported architecture.");
  const stage = JSON.parse(await fs.readFile(path.join(stageRoot, "package.json"), "utf8"));
  assert.equal(stage.productName, "DocNest");
  assert.equal(stage.build.appId, "dev.docnest.local");
  assert.equal(stage.build.mac.identity, null);
  assert.equal(stage.build.mac.notarize, false);

  for (const relative of [
    "code/apps/desktop/main/src/main.cjs",
    "code/apps/desktop/main/src/packaged-helper.cjs",
    "code/apps/desktop/preload/src/preload.cjs",
    "code/apps/desktop/renderer/dist/index.html",
    "code/packages/sync-core/src/sync-engine.cjs",
    "code/packages/storage/src/sync-project-storage.cjs",
    "code/packages/platform-macos/src/safe-filesystem.cjs"
  ]) await requireRegularFile(path.join(stageRoot, relative));

  for (const excluded of [".git", "agents", "tests", "design", "views", ".env"]) {
    await assert.rejects(fs.lstat(path.join(stageRoot, excluded)), { code: "ENOENT" });
  }
  const app = await findApp();
  const resources = path.join(app, "Contents/Resources");
  const executable = path.join(app, "Contents/MacOS/DocNest");
  await requireRegularFile(executable);
  assert.deepEqual(actualArch(executable), [arch], "Electron executable architecture mismatch.");
  await requireRegularFile(path.join(resources, "app.asar"));
  const helper = await resolveNativeHelper({ packaged: true, resourcesPath: resources });
  assert.deepEqual(actualArch(helper), [arch], "Packaged helper architecture mismatch.");

  const version = execFileSync("/usr/bin/plutil", [
    "-extract", "CFBundleShortVersionString", "raw", "-o", "-",
    path.join(app, "Contents/Info.plist")
  ], { encoding: "utf8" }).trim();
  assert.equal(version, stage.version);
  if (format === "dmg") {
    await requireRegularFile(path.join(outputRoot, "DocNest-" + stage.version + "-" + arch + ".dmg"));
  }
  await verifySafeFilesystem(helper);
  console.log("PASS: packaged DocNest.app metadata, paths, architecture, and native SafeFilesystem operations.");
  console.log("Not release certified: unsigned/not notarized; perform GUI and live Notion smoke tests on target Mac.");
  return { app, helper };
}

if (require.main === module) {
  const archFlag = process.argv.find((v) => v.startsWith("--arch="));
  const fmtFlag = process.argv.find((v) => v.startsWith("--format="));
  verifyPackage({
    arch: archFlag ? archFlag.slice(7) : process.arch,
    format: fmtFlag ? fmtFlag.slice(9) : "app"
  }).catch((error) => { console.error(error); process.exitCode = 1; });
}
module.exports = { verifyPackage, verifySafeFilesystem, findApp };