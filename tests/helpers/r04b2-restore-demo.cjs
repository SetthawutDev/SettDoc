/*
 * Purpose: Provides controlled r04b2 restore demo fixtures so safety tests do not depend on private projects or credentials.
 * Used by:
 *   No direct maintained consumer identified.
 */
"use strict";
const { nativeHelperSources } = require("../../packages/platform-macos/src/native-helper-sources.cjs");

// Explicit synthetic-only command. No account, Keychain, app startup, or user
// mirror access. The runtime migration adapter itself has no temp-path guard;
// its caller must provide approval bound to exact metadata and root identity.
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { createHash } = require("node:crypto");
const { RuntimeStorageState } = require("../../packages/storage/src/runtime-storage-state.cjs");
const { SafePageCommitter } = require("../../packages/storage/src/safe-page-commit.cjs");
const { convertPageToCandidate } = require("../../packages/sync-core/src/markdown-converter.cjs");
const { MacOSSafeFilesystem } = require("../../packages/platform-macos/src/safe-filesystem.cjs");
const { createSafeFilesystemCommandExecutor } = require("../../packages/platform-macos/src/safe-filesystem-command-executor.cjs");
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
// Each scenario owns its temporary state so failures and parallel workers cannot contaminate
// another scenario.
async function main() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "docnest-b2-restore-demo-")));
  try {
    const helper = path.join(root, "safe-filesystem");
    await promisify(execFile)("/usr/bin/xcrun", ["clang", "-std=c11", "-Wall", "-Wextra", "-Werror",
      ...nativeHelperSources(path.resolve(__dirname, "../../packages/platform-macos/native/docnest-safe-filesystem.c")), "-o", helper]);
    const factory = (storageRoot) => new MacOSSafeFilesystem({ rootPath: storageRoot, helperExecutable: helper,
      executor: createSafeFilesystemCommandExecutor(helper) });
    const committer = new SafePageCommitter({ safeFilesystemFactory: factory });
    const candidate = convertPageToCandidate({ projectId: "demo", targetRelativePath: "index.md",
      page: { pageId: "demo", title: "Synthetic", blocks: [] } });
    await committer.commit({ storageRoot: root, candidate });
    await fs.writeFile(path.join(root, "index.md"), "synthetic disposable drift");
    await committer.recordConflict({ storageRoot: root, projectId: "demo", pageId: "demo" });
    const manifestPath = path.join(root, ".docnest/manifest.json");
    const value = JSON.parse(await fs.readFile(manifestPath));
    value.pages[0].conflict.state = "keep_local";
    const original = Buffer.from(JSON.stringify(value));
    await fs.writeFile(manifestPath, original);
    const interrupted = new RuntimeStorageState(committer, { checkpoint: (name) => {
      if (name === "after_manifest_mutation") throw new Error("synthetic migration interruption");
    } });
    const approval = await interrupted.migrationPlan({ storageRoot: root, projectId: "demo" });
    const input = { storageRoot: root, projectId: "demo", approval };
    await assert.rejects(interrupted.migrate(input), /synthetic migration interruption/);
    const restarted = new RuntimeStorageState(committer);
    await restarted.migrate(input);
    assert.equal(JSON.parse(await fs.readFile(manifestPath)).pages[0].conflict, undefined);
    await restarted.migrate({ ...input, restore: true });
    const restored = await fs.readFile(manifestPath);
    assert.deepEqual(restored, original);
    assert.equal((await restarted.migrate({ ...input, restore: true })).status, "already_applied");
    assert.equal(await fs.readFile(path.join(root, "index.md"), "utf8"), "synthetic disposable drift");
    console.log(JSON.stringify({ status: "PASS", byteExactRestore: true, repeatedRestart: true,
      originalSha256: hash(original), restoredSha256: hash(restored), outputUntouchedByMigration: true }));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(() => { console.error("R04B2 synthetic restore demonstration failed."); process.exitCode = 1; });
