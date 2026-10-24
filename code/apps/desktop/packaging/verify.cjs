"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const { desktop, stage, architectures, targetArchitecture } = require("./build.cjs");
async function filesIn(directory, prefix = "") {
  const result = [];
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const relative = path.join(prefix, entry.name);
    assert.ok(!entry.isSymbolicLink(), `Unexpected symlink: ${relative}`);
    if (entry.isDirectory()) result.push(...await filesIn(path.join(directory, entry.name), relative));
    else { assert.ok(entry.isFile()); result.push(relative); }
  }
  return result.sort();
}
async function verifyTree(tree) {
  const files = await filesIn(tree);
  const expected = await filesIn(stage);
  assert.deepEqual(files, expected, "Artifact contains exactly the generated staging files");
  const metadata = JSON.parse(await fs.readFile(path.join(tree, "package.json"), "utf8"));
  assert.equal(metadata.version, require("../package.json").version);
  assert.equal(metadata.productName, "DocNest");
  for (const file of files) {
    assert.ok(/^(package\.json|apps\/desktop\/(main\/(src\/[^/]+\.cjs|assets\/MenuBarTemplate(@2x)?\.png)|preload\/src\/preload\.cjs|renderer\/dist\/(index\.html|assets\/[^/]+\.(js|css)))|packages\/[^/]+\/src\/[^/]+\.cjs)$/.test(file), `Unexpected runtime material: ${file}`);
    const bytes = await fs.readFile(path.join(tree, file));
    assert.deepEqual(bytes, await fs.readFile(path.join(stage, file)), `Staged content: ${file}`);
    assert.ok(!bytes.includes(Buffer.from(desktop)), "No build machine path embedded");
    assert.ok(!/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|secret_[a-zA-Z0-9]{20,}|ntn_[a-zA-Z0-9]{20,}/.test(bytes.toString()), "No known credential markers");
    if (file.endsWith(".cjs")) {
      for (const match of bytes.toString().matchAll(/require\(["']([^"']+)["']\)/g)) {
        const name = match[1];
        if (name === "electron" || name.startsWith("node:")) continue;
        assert.ok(name.startsWith("."), `Unexpected external dependency: ${name}`);
        const resolved = require.resolve(path.resolve(tree, path.dirname(file), name));
        assert.ok(resolved.startsWith(tree + path.sep), "Dependency remains inside artifact");
      }
    }
  }
  for (const file of ["apps/desktop/main/src/main.cjs", "apps/desktop/preload/src/preload.cjs", "apps/desktop/renderer/dist/index.html"]) assert.ok(files.includes(file));
}
async function smokeHelper(resources) {
  const { resolvePackagedHelper } = require(path.join(resources, "app/apps/desktop/main/src/packaged-helper.cjs"));
  const helper = await resolvePackagedHelper(resources);
  const { createSyncRuntime } = require(path.join(resources, "app/apps/desktop/main/src/sync-runtime.cjs"));
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-package-helper-"));
  try {
    const root = await fs.realpath(temporary);
    const runtime = createSyncRuntime({ stateDirectory: path.join(root, "state"), isPackaged: true, resourcesPath: resources });
    const safe = await runtime.createMigrationFilesystem(root);
    assert.equal(safe.helperExecutable, helper);
    await safe.checkCapabilities();
    await fs.writeFile(path.join(root, "candidate"), "synthetic packaging fixture");
    await safe.publishExclusive("candidate", "published");
    assert.equal(await fs.readFile(path.join(root, "published"), "utf8"), "synthetic packaging fixture");
    await fs.symlink(os.tmpdir(), path.join(root, "escape"));
    await assert.rejects(safe.inspectEntry("escape/outside"));
    // Exercise the native boundary itself, independently of JS path validation.
    const { createSafeFilesystemCommandExecutor, MAX_SAFE_FILESYSTEM_OUTPUT_BYTES } = require(path.join(resources, "app/packages/platform-macos/src/safe-filesystem-command-executor.cjs"));
    const result = await createSafeFilesystemCommandExecutor(helper).execute({ executable: helper, args: ["inspect", root, "../outside"], shell: false, maxOutputBytes: MAX_SAFE_FILESYSTEM_OUTPUT_BYTES });
    assert.equal(JSON.parse(result.stdout).ok, false);
    await assert.rejects(fs.access(path.join(root, "state/native")), "Installed runtime did not compile into app state");
  } finally { await fs.rm(temporary, { recursive: true, force: true }); }
}
async function verify(arch = process.arch, requireDmg = true) {
  targetArchitecture(arch);
  const app = path.join(desktop, "release", arch === "arm64" ? "mac-arm64" : "mac", "DocNest.app");
  const resources = path.join(app, "Contents/Resources");
  await verifyTree(path.join(resources, "app"));
  const plist = path.join(app, "Contents/Info.plist");
  const readPlist = (key) => execFileSync("/usr/libexec/PlistBuddy", ["-c", `Print :${key}`, plist], { encoding: "utf8" }).trim();
  assert.equal(readPlist("CFBundleIdentifier"), "dev.docnest.local");
  assert.equal(readPlist("CFBundleName"), "DocNest");
  assert.equal(readPlist("CFBundleShortVersionString"), require("../package.json").version);
  for (const executable of [path.join(app, "Contents/MacOS/DocNest"), path.join(resources, "native/docnest-safe-filesystem")]) {
    assert.equal(execFileSync("/usr/bin/lipo", ["-archs", executable], { encoding: "utf8" }).trim(), architectures[arch]);
  }
  await smokeHelper(resources);
  if (requireDmg) {
    const dmg = path.join(desktop, "release", `DocNest-${require("../package.json").version}-${arch}-local.dmg`);
    await fs.access(dmg);
    execFileSync("/usr/bin/hdiutil", ["verify", dmg], { stdio: "inherit" });
  }
  console.log(`PASS ${arch}: self-contained artifact, metadata, architecture, packaged helper safety${requireDmg ? ", DMG" : ""}`);
  return app;
}
module.exports = { filesIn, verifyTree, smokeHelper, verify };
if (require.main === module) verify(process.argv[2]).catch((error) => { console.error(error); process.exitCode = 1; });
