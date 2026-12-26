/*
 * Purpose: Provides per-worker setup, live hook-owned resources, and shared fixture utilities for the related split behavior suites.
 * Used by:
 *   - tests/engine/native-safe-filesystem.discovery.test.cjs
 *   - tests/engine/native-safe-filesystem.paths.test.cjs
 *   - tests/engine/native-safe-filesystem.publication.test.cjs
 *   - tests/engine/native-safe-filesystem.recovery.test.cjs
 *   - tests/engine/native-safe-filesystem.test.cjs
 */

const { nativeHelperSources } = require("../../packages/platform-macos/src/native-helper-sources.cjs");

const assert = require("node:assert/strict");

const { execFile, spawn } = require("node:child_process");

const { once } = require("node:events");

const fs = require("node:fs/promises");

const os = require("node:os");

const path = require("node:path");

const { after, before, test } = require("node:test");

const { promisify } = require("node:util");


const {
  MAX_SAFE_FILESYSTEM_OUTPUT_BYTES,
  SafeFilesystemExecutionError,
  createSafeFilesystemCommandExecutor,
} = require("../../packages/platform-macos/src/safe-filesystem-command-executor.cjs");

const {
  MacOSSafeFilesystem,
  NATIVE_PATH_MAX_BYTES,
  SAFE_FILESYSTEM_DURABILITY_STATES,
  SAFE_FILESYSTEM_ERROR_CODES,
  SAFE_FILESYSTEM_MUTATION_STATES,
  SafeFilesystemError,
} = require("../../packages/platform-macos/src/safe-filesystem.cjs");


const execFileAsync = promisify(execFile);

const nativeSourcePath = path.resolve(
  __dirname,
  "../../packages/platform-macos/native/docnest-safe-filesystem.c",
);

const compilerArguments = [
  "clang",
  "-std=c11",
  "-Wall",
  "-Wextra",
  "-Werror",
  "-Wpedantic",
  "-Wconversion",
  "-Wshadow",
  "-Wformat=2",
  "-Wstrict-prototypes",
  "-Wmissing-prototypes",
];


let buildDirectory;

let helperExecutable;

let productionHelperExecutable;


before(async () => {
  buildDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-native-safe-fs-build-"));
  helperExecutable = path.join(buildDirectory, "docnest-safe-filesystem-test");
  productionHelperExecutable = path.join(buildDirectory, "docnest-safe-filesystem-production");
  const options = {
    encoding: "utf8",
    maxBuffer: MAX_SAFE_FILESYSTEM_OUTPUT_BYTES,
    shell: false,
  };
  await execFileAsync("/usr/bin/xcrun", [
    ...compilerArguments,
    "-DDOCNEST_SAFEFS_TEST_HOOKS",
    ...nativeHelperSources(nativeSourcePath),
    "-o",
    helperExecutable,
  ], options);
  await execFileAsync("/usr/bin/xcrun", [
    ...compilerArguments,
    ...nativeHelperSources(nativeSourcePath),
    "-o",
    productionHelperExecutable,
  ], options);
});


after(async () => {
  if (buildDirectory) await fs.rm(buildDirectory, { recursive: true, force: true });
});


async function createSyntheticRoot(t, prefix = "docnest-native-safe-fs-") {
  const created = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  const root = await fs.realpath(created);
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}


function createSafeFilesystem(root, executor = createSafeFilesystemCommandExecutor(helperExecutable)) {
  return new MacOSSafeFilesystem({
    rootPath: root,
    helperExecutable,
    executor,
  });
}


function collectChild(child) {
  const stdout = [];
  const stderr = [];
  let stdoutBytes = 0;
  let stderrBytes = 0;

  child.stdout.on("data", (chunk) => {
    stdoutBytes += chunk.length;
    assert.ok(stdoutBytes <= MAX_SAFE_FILESYSTEM_OUTPUT_BYTES);
    stdout.push(chunk);
  });
  child.stderr.on("data", (chunk) => {
    stderrBytes += chunk.length;
    assert.ok(stderrBytes <= MAX_SAFE_FILESYSTEM_OUTPUT_BYTES);
    stderr.push(chunk);
  });

  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (exitCode) => {
      resolve({
        exitCode,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
      });
    });
  });
}


async function runNative(args, options = {}) {
  const child = spawn(helperExecutable, args, {
    env: { ...process.env, ...(options.env || {}) },
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return collectChild(child);
}


async function runPausedMutation(args, inject, checkpoint = "before_inspection") {
  const afterInspection = checkpoint === "after_inspection";
  const child = spawn(helperExecutable, args, {
    env: {
      ...process.env,
      [afterInspection
        ? "DOCNEST_SAFEFS_TEST_AFTER_INSPECT_READY_FD"
        : "DOCNEST_SAFEFS_TEST_READY_FD"]: "3",
      [afterInspection
        ? "DOCNEST_SAFEFS_TEST_AFTER_INSPECT_CONTINUE_FD"
        : "DOCNEST_SAFEFS_TEST_CONTINUE_FD"]: "4",
    },
    shell: false,
    stdio: ["ignore", "pipe", "pipe", "pipe", "pipe"],
  });
  const completion = collectChild(child);
  await once(child.stdio[3], "data");
  await inject();
  child.stdio[4].end("1");
  return completion;
}


function parseNative(response) {
  assert.equal(response.stderr, "");
  return JSON.parse(response.stdout);
}


async function captureSafeFilesystemError(promise, code, expected = {}) {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof SafeFilesystemError);
    assert.equal(error.code, code);
    for (const [key, value] of Object.entries(expected)) assert.equal(error[key], value);
    return error;
  }
  assert.fail("Expected SafeFilesystemError.");
}


function mutationErrorResponse(operation, overrides = {}) {
  return {
    exitCode: 1,
    stdout: JSON.stringify({
      ok: false,
      operation,
      code: "OPERATION_FAILED",
      systemError: 5,
      mutationState: "applied",
      durability: "failed",
      ...overrides,
    }),
    stderr: "",
  };
}
// Getters retain live hook-owned resources; each test worker has its own fixture module.
Object.defineProperties(module.exports, {
  nativeHelperSources: { enumerable: true, get: () => nativeHelperSources },
  assert: { enumerable: true, get: () => assert },
  execFile: { enumerable: true, get: () => execFile },
  spawn: { enumerable: true, get: () => spawn },
  once: { enumerable: true, get: () => once },
  fs: { enumerable: true, get: () => fs },
  os: { enumerable: true, get: () => os },
  path: { enumerable: true, get: () => path },
  after: { enumerable: true, get: () => after },
  before: { enumerable: true, get: () => before },
  test: { enumerable: true, get: () => test },
  promisify: { enumerable: true, get: () => promisify },
  MAX_SAFE_FILESYSTEM_OUTPUT_BYTES: { enumerable: true, get: () => MAX_SAFE_FILESYSTEM_OUTPUT_BYTES },
  SafeFilesystemExecutionError: { enumerable: true, get: () => SafeFilesystemExecutionError },
  createSafeFilesystemCommandExecutor: { enumerable: true, get: () => createSafeFilesystemCommandExecutor },
  MacOSSafeFilesystem: { enumerable: true, get: () => MacOSSafeFilesystem },
  NATIVE_PATH_MAX_BYTES: { enumerable: true, get: () => NATIVE_PATH_MAX_BYTES },
  SAFE_FILESYSTEM_DURABILITY_STATES: { enumerable: true, get: () => SAFE_FILESYSTEM_DURABILITY_STATES },
  SAFE_FILESYSTEM_ERROR_CODES: { enumerable: true, get: () => SAFE_FILESYSTEM_ERROR_CODES },
  SAFE_FILESYSTEM_MUTATION_STATES: { enumerable: true, get: () => SAFE_FILESYSTEM_MUTATION_STATES },
  SafeFilesystemError: { enumerable: true, get: () => SafeFilesystemError },
  execFileAsync: { enumerable: true, get: () => execFileAsync },
  nativeSourcePath: { enumerable: true, get: () => nativeSourcePath },
  compilerArguments: { enumerable: true, get: () => compilerArguments },
  buildDirectory: { enumerable: true, get: () => buildDirectory, set: value => { buildDirectory = value; } },
  helperExecutable: { enumerable: true, get: () => helperExecutable, set: value => { helperExecutable = value; } },
  productionHelperExecutable: { enumerable: true, get: () => productionHelperExecutable, set: value => { productionHelperExecutable = value; } },
  createSyntheticRoot: { enumerable: true, get: () => createSyntheticRoot },
  createSafeFilesystem: { enumerable: true, get: () => createSafeFilesystem },
  collectChild: { enumerable: true, get: () => collectChild },
  runNative: { enumerable: true, get: () => runNative },
  runPausedMutation: { enumerable: true, get: () => runPausedMutation },
  parseNative: { enumerable: true, get: () => parseNative },
  captureSafeFilesystemError: { enumerable: true, get: () => captureSafeFilesystemError },
  mutationErrorResponse: { enumerable: true, get: () => mutationErrorResponse },
});
