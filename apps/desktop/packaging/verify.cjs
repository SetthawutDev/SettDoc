/*
 * Purpose: Verifies package contents, dependency containment, native architecture/signatures, and the installed helper boundary.
 * Used by:
 *   - apps/desktop/packaging/build.cjs
 *   - apps/desktop/packaging/smoke.cjs
 *   - tests/integration/desktop-packaging.test.cjs
 */
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const { desktop, stage, architectures, minimumMacOSVersion, applicationId, cliModules, targetArchitecture } = require("./build.cjs");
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
  assert.equal(metadata.productName, "SettDoc");
  assert.equal(metadata.main, "apps/desktop/main/src/main.cjs");
  for (const file of files) {
    assert.ok(/^(package\.json|apps\/cli\/src\/(arguments|main|output|runtime-context)\.cjs|apps\/desktop\/(main\/(src\/[^/]+\.cjs|assets\/MenuBarTemplate(@2x)?\.png)|preload\/src\/preload\.cjs|renderer\/dist\/(index\.html|assets\/[^/]+\.(js|css)))|packages\/(?:[^/]+\/src\/[^/]+\.cjs|(?:storage|sync-core)\/src\/internal\/[a-z0-9-]+(?:\/[a-z0-9-]+)*\.cjs))$/.test(file), `Unexpected runtime material: ${file}`);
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
  for (const file of cliModules) assert.ok(files.includes(`apps/cli/src/${file}`), `Required CLI module: ${file}`);
  // main.cjs selects these three services dynamically; the literal-require scan cannot see them.
  for (const name of ["project-catalog", "page-retrieval", "keyword-search"]) {
    assert.ok(files.includes(`packages/storage/src/${name}.cjs`), `Required CLI service: ${name}`);
  }
}
async function verifyCliResources(application, arch) {
  targetArchitecture(arch);
  const resources = path.join(application, "Contents/Resources");
  for (const [directory, expected] of [["bin", ["docnest", "settdoc"]], ["native", ["docnest-safe-filesystem"]]]) {
    assert.deepEqual(await filesIn(path.join(resources, directory)), expected);
  }
  const launcher = path.join(resources, "bin/docnest");
  await fs.access(launcher, require("node:fs").constants.X_OK);
  assert.deepEqual(await fs.readFile(launcher), await fs.readFile(path.join(__dirname, "docnest")));
  assert.equal((await fs.stat(launcher)).mode & 0o777, 0o755, "Installed launcher mode");
  const { getCurrentFuseWire, FuseV1Options } = require("@electron/fuses");
  assert.equal((await getCurrentFuseWire(application))[FuseV1Options.RunAsNode], 49, "CLI requires enabled RunAsNode fuse");
  const plist = path.join(application, "Contents/Info.plist");
  assert.equal(execFileSync("/usr/libexec/PlistBuddy", ["-c", "Print :LSMinimumSystemVersion", plist], { encoding: "utf8" }).trim(), minimumMacOSVersion);
  for (const executable of [path.join(application, "Contents/MacOS/SettDoc"), path.join(resources, "native/docnest-safe-filesystem")]) {
    assert.equal(execFileSync("/usr/bin/lipo", ["-archs", executable], { encoding: "utf8" }).trim(), architectures[arch]);
  }
  const commands = execFileSync("/usr/bin/otool", ["-l", path.join(resources, "native/docnest-safe-filesystem")], { encoding: "utf8" });
  assert.equal(/\bminos\s+(\S+)/.exec(commands)?.[1], minimumMacOSVersion, "Helper deployment target");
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
async function verifySignatures(application) {
  await fs.access(path.join(application, "Contents/_CodeSignature/CodeResources"));
  execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", "--verbose=2", application]);
  // The external native helper is a resource, so also verify its own signature.
  execFileSync("/usr/bin/codesign", ["--verify", "--strict", "--verbose=2",
    path.join(application, "Contents/Resources/native/docnest-safe-filesystem")]);
}
async function verify(arch = process.arch, requireDmg = true) {
  targetArchitecture(arch);
  const app = path.join(desktop, "release", arch === "arm64" ? "mac-arm64" : "mac", "SettDoc.app");
  const resources = path.join(app, "Contents/Resources");
  await verifyTree(path.join(resources, "app"));
  await verifyCliResources(app, arch);
  const plist = path.join(app, "Contents/Info.plist");
  const readPlist = (key) => execFileSync("/usr/libexec/PlistBuddy", ["-c", `Print :${key}`, plist], { encoding: "utf8" }).trim();
  assert.equal(readPlist("CFBundleIdentifier"), applicationId);
  assert.equal(readPlist("CFBundleName"), "SettDoc");
  assert.equal(readPlist("CFBundleShortVersionString"), require("../package.json").version);
  assert.equal(readPlist("CFBundleVersion"), require("../package.json").version);
  for (const executable of [path.join(app, "Contents/MacOS/SettDoc"), path.join(resources, "native/docnest-safe-filesystem")]) {
    assert.equal(execFileSync("/usr/bin/lipo", ["-archs", executable], { encoding: "utf8" }).trim(), architectures[arch]);
  }
  await verifySignatures(app);
  await smokeHelper(resources);
  if (requireDmg) {
    const dmg = path.join(desktop, "release", `SettDoc-${require("../package.json").version}-${arch}-local.dmg`);
    await fs.access(dmg);
    execFileSync("/usr/bin/hdiutil", ["verify", dmg], { stdio: "inherit" });
  }
  console.log(`PASS ${arch}: self-contained artifact, metadata, architecture, sealed signatures, packaged helper safety${requireDmg ? ", DMG" : ""}`);
  return app;
}
module.exports = { filesIn, verifyTree, verifyCliResources, smokeHelper, verifySignatures, verify };
if (require.main === module) verify(process.argv[2]).catch((error) => { console.error(error); process.exitCode = 1; });
