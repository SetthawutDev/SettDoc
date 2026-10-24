"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const repositoryRoot = path.resolve(__dirname, "../../../..");
const desktopRoot = path.join(repositoryRoot, "code/apps/desktop");
const stageRoot = path.join(desktopRoot, ".package-stage");
const outputRoot = path.join(desktopRoot, "release");
const buildToolVersion = "26.0.20";
const runtimeDirectories = Object.freeze([
  "code/apps/desktop/main/src",
  "code/apps/desktop/preload/src",
  "code/apps/desktop/renderer/dist",
  "code/packages/platform-macos/src",
  "code/packages/shared-contracts/src",
  "code/packages/storage/src",
  "code/packages/sync-core/src",
]);

function requireArch(arch, hostArch = process.arch) {
  if (process.platform !== "darwin" && require.main === module) {
    throw new Error("macOS packaging must run on macOS.");
  }
  if (!["arm64", "x64"].includes(arch)) throw new Error("Only arm64 and x64 packages are supported.");
  if (arch !== hostArch) throw new Error("Build on a native " + arch + " macOS host; cross-architecture packaging is disabled.");
  return arch;
}

async function assertNoSymlinks(root) {
  for (const entry of await fs.readdir(root, { withFileTypes: true })) {
    const file = path.join(root, entry.name);
    if (entry.isSymbolicLink()) throw new Error("Refusing symlink in production staging: " + file);
    if (entry.isDirectory()) await assertNoSymlinks(file);
    else if (!entry.isFile()) throw new Error("Unsupported staging entry: " + file);
  }
}

async function stageRuntime({ sourceRoot = repositoryRoot, destination = stageRoot, electronVersion } = {}) {
  const desktop = path.join(sourceRoot, "code/apps/desktop");
  await fs.access(path.join(desktop, "renderer/dist/index.html"));
  const desktopPackage = JSON.parse(await fs.readFile(path.join(desktop, "package.json"), "utf8"));
  if (!/^[0-9]+\.[0-9]+\.[0-9]+/.test(desktopPackage.version)) {
    throw new Error("Desktop package must define a valid version.");
  }
  if (!electronVersion || typeof electronVersion !== "string") {
    throw new Error("An exact installed Electron version is required.");
  }
  await fs.rm(destination, { recursive: true, force: true });
  await fs.mkdir(destination, { recursive: true });
  for (const relative of runtimeDirectories) {
    const from = path.join(sourceRoot, relative);
    const to = path.join(destination, relative);
    await fs.mkdir(path.dirname(to), { recursive: true });
    await fs.cp(from, to, { recursive: true, force: false, errorOnExist: true });
    await assertNoSymlinks(to);
  }
  const packageMetadata = {
    name: "docnest-local-build",
    productName: "DocNest",
    version: desktopPackage.version,
    private: true,
    main: "code/apps/desktop/main/src/main.cjs",
    description: "Local validation build; not signed or notarized for public release",
    build: {
      appId: "dev.docnest.local",
      productName: "DocNest",
      asar: true,
      npmRebuild: false,
      electronVersion,
      artifactName: "DocNest-" + "$" + "{version}-" + "$" + "{arch}." + "$" + "{ext}",
      directories: { output: "../release" },
      files: [
        "package.json",
        "code/apps/desktop/main/src/**/*",
        "code/apps/desktop/preload/src/**/*",
        "code/apps/desktop/renderer/dist/**/*",
        "code/packages/*/src/**/*"
      ],
      extraResources: [{ from: "native", to: "native", filter: ["docnest-safe-filesystem"] }],
      mac: { identity: null, notarize: false, category: "public.app-category.productivity" },
      dmg: {
        title: "DocNest Local Validation",
        contents: [
          { x: 140, y: 180, type: "file" },
          { x: 400, y: 180, type: "link", path: "/Applications" }
        ]
      }
    }
  };
  await fs.writeFile(path.join(destination, "package.json"), JSON.stringify(packageMetadata, null, 2) + "\n", { mode: 0o600 });
  return packageMetadata;
}

function nativeCompilerArgs({ arch, source, output }) {
  return [
    "clang", "-arch", arch, "-std=c11",
    "-Wall", "-Wextra", "-Werror", "-Wpedantic", "-Wconversion", "-Wshadow",
    "-Wformat=2", "-Wstrict-prototypes", "-Wmissing-prototypes",
    source, "-o", output
  ];
}

async function buildNativeHelper(arch, destination = stageRoot) {
  const source = path.join(repositoryRoot, "code/packages/platform-macos/native/docnest-safe-filesystem.c");
  const binary = path.join(destination, "native/docnest-safe-filesystem");
  await fs.mkdir(path.dirname(binary), { recursive: true });
  execFileSync("/usr/bin/xcrun", nativeCompilerArgs({ arch, source, output: binary }), { stdio: "inherit" });
  await fs.chmod(binary, 0o755);
  const arches = execFileSync("/usr/bin/lipo", ["-archs", binary], { encoding: "utf8" }).trim().split(/\s+/);
  if (arches.length !== 1 || arches[0] !== arch) {
    throw new Error("SafeFilesystem binary has unexpected architecture: " + arches.join(","));
  }
  return binary;
}

async function main() {
  const format = process.argv.includes("--format=dmg") ? "dmg" : "app";
  const archOption = process.argv.find((value) => value.startsWith("--arch="));
  const arch = requireArch(archOption ? archOption.slice("--arch=".length) : process.arch);
  const electronVersion = JSON.parse(await fs.readFile(path.join(desktopRoot, "node_modules/electron/package.json"), "utf8")).version;
  execFileSync("npm", ["run", "build"], { cwd: desktopRoot, stdio: "inherit" });
  await stageRuntime({ electronVersion });
  await buildNativeHelper(arch);
  await fs.rm(outputRoot, { recursive: true, force: true });
  execFileSync("npm", [
    "exec", "--yes", "--package=electron-builder@" + buildToolVersion,
    "--", "electron-builder", "--projectDir", stageRoot,
    "--mac", ...(format === "app" ? ["--dir"] : ["dmg"]),
    "--" + arch, "--publish", "never"
  ], {
    cwd: desktopRoot,
    stdio: "inherit",
    env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: "false" }
  });
  execFileSync(process.execPath, [
    path.join(__dirname, "verify-package.cjs"),
    "--arch=" + arch, "--format=" + format
  ], { cwd: desktopRoot, stdio: "inherit" });
}

if (require.main === module) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}

module.exports = { stageRuntime, nativeCompilerArgs, requireArch, runtimeDirectories };