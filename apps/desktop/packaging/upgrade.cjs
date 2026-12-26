/*
 * Purpose: Coordinates local application replacement using the validated package and upgrade preconditions.
 * Used by:
 *   No direct maintained consumer identified.
 */
"use strict";
// External installation/upgrade check. Never selects a production profile.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { smoke } = require("./smoke.cjs");
const { SettingsRepository } = require("../../../packages/storage/src/settings-repository.cjs");
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
async function inventory(root, prefix = "") {
  const result = {};
  for (const entry of await fs.readdir(path.join(root, prefix), { withFileTypes: true })) {
    const relative = path.join(prefix, entry.name);
    if (entry.isDirectory()) Object.assign(result, await inventory(root, relative));
    else { assert.ok(entry.isFile()); result[relative] = digest(await fs.readFile(path.join(root, relative))); }
  }
  return result;
}
async function upgrade(preview, dmg) {
  assert.ok(path.isAbsolute(preview) && path.isAbsolute(dmg), "Use absolute preview app and final DMG paths");
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "docnest-installed-upgrade-")));
  const installed = path.join(root, "Applications/DocNest.app"), mount = path.join(root, "image");
  const profile = path.join(root, "Application Support/DocNest"), mirror = path.join(root, "User Mirrors");
  const projectId = "11111111111111111111111111111111", pageId = "22222222222222222222222222222222";
  let mounted = false;
  try {
    await fs.mkdir(path.dirname(installed), { recursive: true }); await fs.mkdir(mount);
    await fs.cp(preview, installed, { recursive: true, verbatimSymlinks: true });
    const repository = new SettingsRepository({ stateDirectory: profile });
    await repository.setMainFolder(mirror); await repository.setGlobalPause(true);
    await repository.addProject({ rootPageId: projectId, rootPageUrl: `https://notion.so/${projectId}`,
      displayTitle: "Synthetic Upgrade Project", relativeMirrorFolder: "Upgrade Project", paused: true });
    const project = path.join(mirror, "Upgrade Project"), content = "# Preserved preview page\nSynthetic local Markdown.\n";
    await fs.mkdir(path.join(project, ".docnest"), { recursive: true });
    await fs.mkdir(path.join(project, "assets"));
    await fs.writeFile(path.join(project, "Page.md"), content);
    await fs.writeFile(path.join(project, "Local Notes.md"), "Unmanaged local file must survive replacement.\n");
    await fs.writeFile(path.join(project, "assets/synthetic.bin"), Buffer.from([0, 1, 2, 3, 255]));
    await fs.writeFile(path.join(project, ".docnest/manifest.json"), JSON.stringify({ version: 1,
      pages: [{ projectId, pageId, targetRelativePath: "Page.md", generatedHash: digest(content) }] }));
    const settings = await fs.readFile(path.join(profile, "settings.json")), mirrors = await inventory(mirror);
    const readPlist = key => execFileSync("/usr/libexec/PlistBuddy", ["-c", `Print :${key}`, path.join(installed, "Contents/Info.plist")], { encoding: "utf8" }).trim();
    assert.equal(readPlist("CFBundleIdentifier"), "io.github.setthawutdev.docnest");
    const credentialModule = "Contents/Resources/app/packages/platform-macos/src/macos-keychain-credential-store.cjs";
    const credentials = await fs.readFile(path.join(installed, credentialModule));
    assert.match(credentials.toString(), /service: "DocNest"/);
    assert.match(credentials.toString(), /account: "Notion Integration Token"/);
    await smoke("arm64", { application: installed, expectedVersion: "1.0.0-preview.1", profile, expectedProjectIds: [projectId] });
    assert.deepEqual(await fs.readFile(path.join(profile, "settings.json")), settings);
    assert.deepEqual(await inventory(mirror), mirrors);
    execFileSync("/usr/bin/hdiutil", ["attach", "-readonly", "-nobrowse", "-mountpoint", mount, dmg], { stdio: "inherit" });
    mounted = true;
    await fs.rm(installed, { recursive: true });
    await fs.cp(path.join(mount, "DocNest.app"), installed, { recursive: true, verbatimSymlinks: true });
    assert.equal(readPlist("CFBundleIdentifier"), "io.github.setthawutdev.docnest");
    assert.equal(readPlist("CFBundleShortVersionString"), "1.0.0");
    assert.deepEqual(await fs.readFile(path.join(installed, credentialModule)), credentials, "Keychain namespace/adapter is identical");
    await smoke("arm64", { application: installed, expectedVersion: "1.0.0", profile, expectedProjectIds: [projectId] });
    assert.deepEqual(await fs.readFile(path.join(profile, "settings.json")), settings, "Preview settings survive final installation unchanged");
    assert.deepEqual(await inventory(mirror), mirrors, "Markdown, assets, manifest and unmanaged files survive unchanged");
    console.log("PASS preview-to-1.0.0 replacement from final DMG: same default profile resolution, project/settings and all mirror bytes preserved; identical Keychain adapter/namespace; both apps launch and quit normally");
  } finally {
    if (mounted) execFileSync("/usr/bin/hdiutil", ["detach", mount], { stdio: "inherit" });
    await fs.rm(root, { recursive: true, force: true });
  }
}
if (require.main === module) upgrade(process.argv[2], process.argv[3]).catch(error => { console.error(error); process.exitCode = 1; });
