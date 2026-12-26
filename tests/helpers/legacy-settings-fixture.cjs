/*
 * Purpose: Provides per-worker setup, live hook-owned resources, and shared fixture utilities for the related split behavior suites.
 * Used by:
 *   - tests/engine/settings-legacy-compatibility.test.cjs
 *   - tests/integration/desktop-legacy-settings-startup.test.cjs
 */
"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");

// Retained V1.0.0-era profile metadata; the canonical V1.0.0 writer omits the two legacy fields.
async function seedSettingsFixture(root, legacy = true) {
  const settings = JSON.parse(await fs.readFile(path.join(__dirname, "../fixtures/settings-v1.0.0-legacy.json"), "utf8"));
  const stateDirectory = path.join(root, "profile"), mirror = path.join(root, "mirrors");
  settings.mainFolder = mirror;
  if (!legacy) { delete settings.storageIdentity; delete settings.connection.workspaceName; }
  const project = path.join(mirror, settings.projects[0].relativeMirrorFolder);
  await fs.mkdir(stateDirectory, { recursive: true });
  await fs.mkdir(path.join(project, ".docnest"), { recursive: true });
  await fs.mkdir(path.join(project, "assets"));
  const markdown = "# Preserved V1 page\nSynthetic Markdown with a local note.\n";
  const hash = createHash("sha256").update(markdown).digest("hex");
  await fs.writeFile(path.join(project, "Page.md"), markdown);
  await fs.writeFile(path.join(project, "Local Notes.md"), "Unmanaged notes stay intact.\n");
  await fs.writeFile(path.join(project, "assets/synthetic.bin"), Buffer.from([0, 1, 2, 255]));
  await fs.writeFile(path.join(project, ".docnest/manifest.json"), JSON.stringify({ version: 1, pages: [{
    projectId: settings.projects[0].rootPageId, pageId: "22222222222222222222222222222222",
    targetRelativePath: "Page.md", generatedHash: hash,
  }] }));
  const settingsPath = path.join(stateDirectory, "settings.json");
  await fs.writeFile(settingsPath, JSON.stringify(settings, null, 2) + "\n");
  const canonical = { ...settings, connection: { ...settings.connection } };
  delete canonical.storageIdentity; delete canonical.connection.workspaceName;
  return { root, stateDirectory, settingsPath, mirror, settings, canonical };
}

async function fileInventory(root, prefix = "") {
  const result = {};
  for (const entry of await fs.readdir(path.join(root, prefix), { withFileTypes: true })) {
    const relative = path.join(prefix, entry.name);
    if (entry.isDirectory()) Object.assign(result, await fileInventory(root, relative));
    else if (entry.isFile()) result[relative] = createHash("sha256").update(await fs.readFile(path.join(root, relative))).digest("hex");
    else throw new Error("Unexpected fixture entry");
  }
  return result;
}
module.exports = { seedSettingsFixture, fileInventory };
