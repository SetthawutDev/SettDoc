/*
 * Purpose: Builds renderer/native artifacts and stages the explicitly allowed runtime for macOS packaging.
 * Used by:
 *   - apps/desktop/packaging/verify.cjs
 *   - tests/integration/desktop-packaging.test.cjs
 */
"use strict";
const { nativeHelperSources } = require("../../../packages/platform-macos/src/native-helper-sources.cjs");

const fs = require("node:fs/promises");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const desktop = path.resolve(__dirname, "..");
const code = path.resolve(desktop, "../..");
const stage = path.join(desktop, "package-stage");
const metadata = require("../package.json");
const architectures = { arm64: "arm64", x64: "x86_64" };
const minimumMacOSVersion = "15.0";
const applicationId = "io.github.setthawutdev.docnest";
const cliModules = ["arguments.cjs", "main.cjs", "output.cjs", "runtime-context.cjs"];
function targetArchitecture(value = process.arch) {
  if (!Object.hasOwn(architectures, value)) throw new Error("Only arm64 and x64 macOS builds are supported.");
  return value;
}
async function copyFiles(source, destination, allowed) {
  await fs.mkdir(destination, { recursive: true });
  for (const entry of await fs.readdir(source, { withFileTypes: true })) {
    if (entry.name === ".gitkeep") continue;
    const from = path.join(source, entry.name), to = path.join(destination, entry.name);
    if (entry.isDirectory()) await copyFiles(from, to, allowed);
    else if (entry.isFile() && allowed(entry.name)) await fs.copyFile(from, to);
    else throw new Error(`Unexpected staging input: ${entry.name}`);
  }
}
async function prepareStage() {
  await fs.access(path.join(desktop, "renderer/dist/index.html"));
  await fs.rm(stage, { recursive: true, force: true });
  await fs.mkdir(stage, { recursive: true });
  await fs.writeFile(path.join(stage, "package.json"), JSON.stringify({
    name: "docnest", productName: "SettDoc", version: metadata.version,
    description: "SettDoc — one-way Notion to local Markdown synchronization",
    private: true, main: "apps/desktop/main/src/main.cjs",
  }, null, 2) + "\n");
  for (const area of ["main/src", "preload/src"]) {
    await copyFiles(path.join(desktop, area), path.join(stage, "apps/desktop", area), (name) => name.endsWith(".cjs"));
  }
  await copyFiles(path.join(code, "apps/cli/src"), path.join(stage, "apps/cli/src"), (name) => cliModules.includes(name));
  await copyFiles(path.join(desktop, "main/assets"), path.join(stage, "apps/desktop/main/assets"), (name) => /^MenuBarTemplate(@2x)?\.png$/.test(name));
  await copyFiles(path.join(desktop, "renderer/dist"), path.join(stage, "apps/desktop/renderer/dist"), (name) => /\.(html|js|css|svg|png|woff2?)$/.test(name));
  for (const name of ["sync-core", "storage", "platform-macos", "shared-contracts"]) {
    await copyFiles(path.join(code, "packages", name, "src"), path.join(stage, "packages", name, "src"), (file) => file.endsWith(".cjs"));
  }
  return stage;
}
async function buildHelper(arch) {
  targetArchitecture(arch);
  if (process.platform !== "darwin") throw new Error("A macOS SDK build host is required.");
  const directory = path.join(desktop, "build/native", arch);
  await fs.mkdir(directory, { recursive: true });
  const executable = path.join(directory, "docnest-safe-filesystem");
  execFileSync("/usr/bin/xcrun", ["clang", "-arch", architectures[arch], `-mmacosx-version-min=${minimumMacOSVersion}`, "-std=c11",
    "-Wall", "-Wextra", "-Werror", "-Wpedantic", "-Wconversion", "-Wshadow",
    "-Wformat=2", "-Wstrict-prototypes", "-Wmissing-prototypes",
    ...nativeHelperSources(path.join(code, "packages/platform-macos/native/docnest-safe-filesystem.c")), "-o", executable], { stdio: "inherit" });
  await fs.chmod(executable, 0o755);
  execFileSync("/usr/bin/lipo", [executable, "-verify_arch", architectures[arch]]);
  return executable;
}
function builderConfiguration(arch) {
  targetArchitecture(arch);
  return {
    appId: applicationId, productName: "SettDoc", asar: false,
    directories: { app: stage, output: path.join(desktop, "release") },
    // Include the extracted private modules; afterPack checks the copied tree against the staged runtime.
    files: ["package.json", "apps/cli/src/*.cjs", "apps/desktop/main/**/*", "apps/desktop/preload/**/*", "apps/desktop/renderer/dist/**/*", "packages/*/src/**/*.cjs"],
    extraResources: [{ from: path.join(desktop, "build/native", arch, "docnest-safe-filesystem"), to: "native/docnest-safe-filesystem" },
      { from: path.join(__dirname, "docnest"), to: "bin/docnest" },
      { from: path.join(__dirname, "docnest"), to: "bin/settdoc" }],
    // Check the final copied runtime before signing or creating distributable artifacts.
    afterPack: async (context) => {
      const application = path.join(context.appOutDir, "SettDoc.app"), verifier = require("./verify.cjs");
      await verifier.verifyTree(path.join(application, "Contents/Resources/app"));
      await verifier.verifyCliResources(application, arch);
    },
    artifactName: `SettDoc-${metadata.version}-${arch}-local.\${ext}`,
    npmRebuild: false, publish: null,
    // Seal the final bundle and nested code without claiming Developer ID trust.
    mac: { category: "public.app-category.productivity", identity: "-", strictVerify: true, notarize: false,
      hardenedRuntime: false, minimumSystemVersion: minimumMacOSVersion, binaries: ["Contents/Resources/native/docnest-safe-filesystem"] },
    dmg: { sign: false, contents: [{ x: 130, y: 180, type: "file" }, { x: 410, y: 180, type: "link", path: "/Applications" }] },
  };
}
async function main() {
  if (Number(process.versions.node.split(".")[0]) < 22 || (Number(process.versions.node.split(".")[0]) === 22 && Number(process.versions.node.split(".")[1]) < 12)) throw new Error("macOS packaging requires Node.js 22.12 or newer.");
  const mode = process.argv[2], arch = targetArchitecture(process.argv[3]);
  if (!["stage", "dir", "dmg"].includes(mode)) throw new Error("Use stage, dir, or dmg, followed by arm64 or x64.");
  execFileSync("npm", ["--prefix", path.join(desktop, "renderer"), "run", "build"], { stdio: "inherit", shell: false });
  await buildHelper(arch);
  await prepareStage();
  if (mode !== "stage") {
    const { build, Platform, Arch } = require("electron-builder");
    await build({ projectDir: desktop, config: builderConfiguration(arch),
      targets: Platform.MAC.createTarget(mode === "dir" ? "dir" : "dmg", arch === "arm64" ? Arch.arm64 : Arch.x64), publish: "never" });
  }
}
module.exports = { desktop, stage, architectures, minimumMacOSVersion, applicationId, cliModules, targetArchitecture, prepareStage, buildHelper, builderConfiguration };
if (require.main === module) main().catch((error) => { console.error(error); process.exitCode = 1; });
