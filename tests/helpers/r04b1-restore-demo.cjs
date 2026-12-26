/*
 * Purpose: Provides controlled r04b1 restore demo fixtures so safety tests do not depend on private projects or credentials.
 * Used by:
 *   No direct maintained consumer identified.
 */
"use strict";
const { nativeHelperSources } = require("../../packages/platform-macos/src/native-helper-sources.cjs");

// Standalone synthetic restore demonstration; no test-runner fixtures, user
// mirrors, credentials, Notion requests, or dependencies beyond native clang.
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { MigrationFoundation } = require("../../packages/storage/src/migration-foundation.cjs");
const { SafePageCommitter } = require("../../packages/storage/src/safe-page-commit.cjs");
const { MacOSSafeFilesystem } = require("../../packages/platform-macos/src/safe-filesystem.cjs");
const { createSafeFilesystemCommandExecutor } = require("../../packages/platform-macos/src/safe-filesystem-command-executor.cjs");
const hash = (value) => createHash("sha256").update(value).digest("hex");

// Each scenario owns its temporary state so failures and parallel workers cannot contaminate
// another scenario.
async function main() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "docnest-r04b1-demo-")));
  try {
    const helper = path.join(root, "safe-filesystem");
    await promisify(execFile)("/usr/bin/xcrun", ["clang", "-std=c11", "-Wall", "-Wextra", "-Werror",
      ...nativeHelperSources(path.resolve(__dirname, "../../packages/platform-macos/native/docnest-safe-filesystem.c")), "-o", helper]);
    const factory = (storageRoot) => new MacOSSafeFilesystem({ rootPath: storageRoot, helperExecutable: helper,
      executor: createSafeFilesystemCommandExecutor(helper) });
    const create = (checkpoint) => new MigrationFoundation({ synthetic: true,
      committer: new SafePageCommitter({ safeFilesystemFactory: factory }), safeFilesystemFactory: factory, checkpoint });
    const generatedHash = hash("generated");
    const legacy = { version: 1, pages: [{ projectId: "demo", pageId: "root", ownershipId: "stable-owner",
      targetRelativePath: "index.md", generatedHash, conflict: { state: "keep_local", ownershipId: "stable-owner",
        generatedHash, observedLocalHash: hash("synthetic drift"), observedAssets: [] } }], projects: [] };
    const original = Buffer.from(JSON.stringify(legacy));
    await fs.mkdir(path.join(root, ".docnest"));
    await fs.writeFile(path.join(root, ".docnest/manifest.json"), original);
    await fs.writeFile(path.join(root, "index.md"), "synthetic drift");
    const run = { storageRoot: root, projectId: "demo" };
    const interrupted = create((name) => { if (name === "after_manifest_mutation") throw new Error("synthetic interruption"); });
    await interrupted.stage(run);
    await assert.rejects(interrupted.publish(run), /synthetic interruption/);
    await create().publish(run);
    assert.equal(JSON.parse(await fs.readFile(path.join(root, ".docnest/manifest.json"))).pages[0].conflict, undefined);
    await create().publish({ ...run, restore: true });
    const restored = await fs.readFile(path.join(root, ".docnest/manifest.json"));
    assert.deepEqual(restored, original);
    assert.equal((await create().publish({ ...run, restore: true })).status, "already_applied");
    assert.equal(await fs.readFile(path.join(root, "index.md"), "utf8"), "synthetic drift");
    console.log(JSON.stringify({ status: "PASS", byteExactRestore: true, repeatedRestart: true,
      originalSha256: hash(original), restoredSha256: hash(restored), generatedOutputUnchanged: true }));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(() => { console.error("Synthetic restore demonstration failed."); process.exitCode = 1; });
