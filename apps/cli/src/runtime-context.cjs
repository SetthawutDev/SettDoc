/*
 * Purpose: Validates source/bundle layout and native helper identity without accepting runtime or profile overrides.
 * Used by:
 *   - apps/cli/src/main.cjs
 *   - tests/integration/agent-query-cli.test.cjs
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { CliError } = require("./arguments.cjs");

// The optional arguments are trusted test context, never environment/CLI overrides.
function resolveLayout({ moduleDirectory = __dirname, executable = process.execPath,
  electronVersion = process.versions.electron } = {}) {
  try {
    const directory = fs.realpathSync(moduleDirectory), root = path.resolve(directory, "../../..");
    if (directory !== path.join(root, "apps/cli/src")) throw new Error();
    const resources = path.dirname(root), contents = path.dirname(resources);
    const bundle = path.basename(root) === "app" && path.basename(resources) === "Resources"
      && path.basename(contents) === "Contents";
    // A source checkout can have any directory name; validate its actual layout
    // and package identity instead of depending on the removed wrapper folder.
    const source = !bundle
      && fs.existsSync(path.join(root, "apps/desktop/package.json"))
      && fs.existsSync(path.join(root, "packages/platform-macos/src/read-only-files.cjs"));
    if (!source && !bundle) throw new Error();
    if (bundle && (!electronVersion || path.dirname(fs.realpathSync(executable)) !== path.join(contents, "MacOS"))) throw new Error();
    const metadataPath = source ? path.join(root, "apps/desktop/package.json") : path.join(root, "package.json");
    const metadata = JSON.parse(fs.readFileSync(metadataPath, "utf8"));
    if (metadata.name !== (source ? "@docnest/desktop" : "docnest") || typeof metadata.version !== "string"
      || /[\r\n]/.test(metadata.version)
      || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(metadata.version)) throw new Error();
    return { kind: source ? "source" : "bundle", root, resources, version: metadata.version };
  } catch { throw new CliError("CLI_FAILED"); }
}

function selectProfile(args) {
  // CLI-01F must verify actual Electron default-profile parity before enabling it.
  if (args.stateDirectory === undefined) throw new CliError("PROFILE_REQUIRED");
  return { selection: "explicit", stateDirectory: args.stateDirectory };
}

// The inspected native object must be the same executable opened for inspection, with the expected
// architecture and no symlink substitution.
function validateHelper(executable, arch) {
  let descriptor;
  try {
    const entry = fs.lstatSync(executable);
    if (!entry.isFile() || entry.isSymbolicLink()) throw new Error();
    fs.accessSync(executable, fs.constants.X_OK);
    descriptor = fs.openSync(executable, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const opened = fs.fstatSync(descriptor);
    if (!opened.isFile() || opened.dev !== entry.dev || opened.ino !== entry.ino) throw new Error();
    const header = Buffer.alloc(8);
    if (fs.readSync(descriptor, header, 0, 8, 0) !== 8 || header.readUInt32LE(0) !== 0xfeedfacf
      || header.readUInt32LE(4) !== (arch === "arm64" ? 0x0100000c : 0x01000007)) throw new Error();
    return executable;
  } catch { throw new CliError("INSPECTION_UNAVAILABLE"); }
  finally { if (descriptor !== undefined) fs.closeSync(descriptor); }
}

async function resolveRuntime(options = {}) {
  const layout = resolveLayout(options), platform = options.platform ?? process.platform, arch = options.arch ?? process.arch;
  if (platform !== "darwin" || !["arm64", "x64"].includes(arch)) throw new CliError("INSPECTION_UNAVAILABLE");
  let helperExecutable;
  if (layout.kind === "source") helperExecutable = path.join(layout.root, "apps/desktop/build/native", arch, "docnest-safe-filesystem");
  else {
    try {
      const { resolvePackagedHelper } = require(path.join(layout.root, "apps/desktop/main/src/packaged-helper.cjs"));
      helperExecutable = await resolvePackagedHelper(layout.resources);
    } catch { throw new CliError("INSPECTION_UNAVAILABLE"); }
  }
  return { helperExecutable: validateHelper(helperExecutable, arch) };
}

module.exports = { resolveLayout, selectProfile, resolveRuntime };
