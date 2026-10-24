"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const {
  stageRuntime, requireArch, nativeCompilerArgs, runtimeDirectories
} = require("../../code/apps/desktop/scripts/package-macos.cjs");
const { resolveNativeHelper } = require("../../code/apps/desktop/main/src/packaged-helper.cjs");

test("packaged helper resolves outside ASAR and never calls a compiler", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-packaged-helper-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const helper = path.join(root, "native/docnest-safe-filesystem");
  await fs.mkdir(path.dirname(helper), { recursive: true });
  await fs.writeFile(helper, "test executable", { mode: 0o755 });
  let called = false;
  assert.equal(await resolveNativeHelper({
    packaged: true, resourcesPath: root,
    developHelper: () => { called = true; throw Error("Compiler must not run."); }
  }), helper);
  assert.equal(called, false);
  await fs.rm(helper);
  await assert.rejects(
    resolveNativeHelper({ packaged: true, resourcesPath: root, developHelper: () => { called = true; } }),
    { code: "PACKAGED_HELPER_MISSING" }
  );
  assert.equal(called, false);
});

test("development helper stays injectable", async () => {
  assert.equal(await resolveNativeHelper({
    packaged: false, developHelper: async () => "/temporary/developer-helper"
  }), "/temporary/developer-helper");
});

test("architectures are host-matched and native compiler enforces target architecture", () => {
  assert.equal(requireArch("arm64", "arm64"), "arm64");
  assert.equal(requireArch("x64", "x64"), "x64");
  assert.throws(() => requireArch("arm64", "x64"), /cross-architecture/);
  assert.throws(() => requireArch("universal", "universal"), /Only arm64 and x64/);
  assert.deepEqual(nativeCompilerArgs({ arch: "arm64", source: "/tmp/a.c", output: "/tmp/bin" }).slice(0, 4),
    ["clang", "-arch", "arm64", "-std=c11"]);
});

test("staging copies only allowlisted runtime folders and preserves relative import layout", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-package-stage-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const src = path.join(root, "src");
  const output = path.join(root, "staged");
  for (const dirname of runtimeDirectories) {
    const dest = path.join(src, dirname);
    await fs.mkdir(dest, { recursive: true });
    await fs.writeFile(path.join(dest, "runtime.cjs"), "module.exports = true;\n");
  }
  const desktop = path.join(src, "code/apps/desktop");
  await fs.writeFile(path.join(desktop, "package.json"),
    JSON.stringify({ name: "@docnest/desktop", version: "0.0.0" }));
  await fs.writeFile(path.join(desktop, "renderer/dist/index.html"), "<!doctype html><html></html>");
  for (const excluded of ["agents/secret.txt", "tests/private-fixture.txt", "design/diagram.svg", ".env"]) {
    const target = path.join(src, excluded);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, "sensitive fixture");
  }
  const metadata = await stageRuntime({ sourceRoot: src, destination: output, electronVersion: "39.0.0" });
  assert.equal(metadata.main, "code/apps/desktop/main/src/main.cjs");
  assert.equal(metadata.version, "0.0.0");
  assert.equal(metadata.build.asar, true);
  assert.equal(metadata.build.mac.notarize, false);
  assert.equal(metadata.build.mac.identity, null);
  for (const dirname of runtimeDirectories) {
    assert.equal(await fs.readFile(path.join(output, dirname, "runtime.cjs"), "utf8"),
      "module.exports = true;\n");
  }
  for (const excluded of ["agents", "tests", "design", ".env"]) {
    await assert.rejects(fs.lstat(path.join(output, excluded)), { code: "ENOENT" });
  }
  assert.ok(metadata.build.files.includes("code/packages/*/src/**/*"));
  assert.ok(metadata.build.extraResources.some((resource) => resource.to === "native"));
});

test("staging rejects unexpected symlinks", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-stage-link-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const src = path.join(root, "src");
  const dest = path.join(root, "out");
  for (const relative of runtimeDirectories) {
    await fs.mkdir(path.join(src, relative), { recursive: true });
  }
  await fs.writeFile(path.join(src, "code/apps/desktop/package.json"), '{"version":"0.0.0"}');
  await fs.writeFile(path.join(src, "code/apps/desktop/renderer/dist/index.html"), "<html/>");
  await fs.symlink("/etc/hosts", path.join(src, "code/apps/desktop/main/src/unsafe-link"));
  await assert.rejects(stageRuntime({ sourceRoot: src, destination: dest, electronVersion: "39.0.0" }),
    /Refusing symlink/);
});