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
} = require("../../code/packages/platform-macos/src/safe-filesystem-command-executor.cjs");
const {
  MacOSSafeFilesystem,
  NATIVE_PATH_MAX_BYTES,
  SAFE_FILESYSTEM_DURABILITY_STATES,
  SAFE_FILESYSTEM_ERROR_CODES,
  SAFE_FILESYSTEM_MUTATION_STATES,
  SafeFilesystemError,
} = require("../../code/packages/platform-macos/src/safe-filesystem.cjs");

const execFileAsync = promisify(execFile);
const nativeSourcePath = path.resolve(
  __dirname,
  "../../code/packages/platform-macos/native/docnest-safe-filesystem.c",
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
    nativeSourcePath,
    "-o",
    helperExecutable,
  ], options);
  await execFileAsync("/usr/bin/xcrun", [
    ...compilerArguments,
    nativeSourcePath,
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

test("capability check reports only proven and explicitly unknown capabilities", async (t) => {
  const root = await createSyntheticRoot(t);
  const safeFs = createSafeFilesystem(root);

  assert.deepEqual(await safeFs.checkCapabilities(), {
    exclusiveRename: "supported",
    atomicSwap: "supported",
    noFollowAny: "unknown",
    resolveBeneath: "unknown",
    rootAnchored: "supported",
  });
});

test("inspection returns transaction-only structural evidence", async (t) => {
  const root = await createSyntheticRoot(t);
  await fs.writeFile(path.join(root, "entry.md"), "private bytes");
  const safeFs = createSafeFilesystem(root);

  const present = await safeFs.inspectEntry("entry.md");
  assert.equal(present.exists, true);
  assert.equal(present.type, "file");
  assert.match(present.device, /^\d+$/);
  assert.match(present.inode, /^\d+$/);
  assert.equal(present.size, String(Buffer.byteLength("private bytes")));
  assert.equal(present.evidenceScope, "live_transaction");
  assert.deepEqual(await safeFs.inspectEntry("absent.md"), {
    exists: false,
    type: null,
    device: null,
    inode: null,
    size: null,
    evidenceScope: "live_transaction",
  });
  assert.equal(Object.hasOwn(present, "contents"), false);
});

test("successful mutation reports applied atomic namespace state and unknown durability", async (t) => {
  const root = await createSyntheticRoot(t);
  const safeFs = createSafeFilesystem(root);
  await fs.writeFile(path.join(root, "candidate.md"), "candidate bytes");

  const result = await safeFs.publishExclusive("candidate.md", "target.md");
  assert.deepEqual(result, {
    atomic: true,
    mutationState: SAFE_FILESYSTEM_MUTATION_STATES.APPLIED,
    durability: SAFE_FILESYSTEM_DURABILITY_STATES.UNKNOWN,
  });
  assert.equal(Object.hasOwn(result, "parentDirectoriesSynced"), false);
  assert.equal(await fs.readFile(path.join(root, "target.md"), "utf8"), "candidate bytes");
});

test("confirmed EXCL collision is not_applied and preserves both objects", async (t) => {
  const root = await createSyntheticRoot(t);
  const safeFs = createSafeFilesystem(root);
  await fs.writeFile(path.join(root, "candidate.md"), "recoverable candidate");
  await fs.writeFile(path.join(root, "target.md"), "concurrent target");

  await captureSafeFilesystemError(
    safeFs.publishExclusive("candidate.md", "target.md"),
    SAFE_FILESYSTEM_ERROR_CODES.ALREADY_EXISTS,
    { mutationState: "not_applied", durability: "not_attempted" },
  );
  assert.equal(await fs.readFile(path.join(root, "candidate.md"), "utf8"), "recoverable candidate");
  assert.equal(await fs.readFile(path.join(root, "target.md"), "utf8"), "concurrent target");
});

test("target creation in the pre-syscall window wins without data loss", async (t) => {
  const root = await createSyntheticRoot(t);
  await fs.writeFile(path.join(root, "candidate.md"), "recoverable candidate");

  const response = await runPausedMutation([
    "publish-exclusive",
    root,
    "candidate.md",
    "target.md",
  ], async () => {
    await fs.writeFile(path.join(root, "target.md"), "intervening target");
  });
  const body = parseNative(response);

  assert.equal(response.exitCode, 1);
  assert.equal(body.code, "ALREADY_EXISTS");
  assert.equal(body.mutationState, "not_applied");
  assert.equal(body.durability, "not_attempted");
  assert.equal(await fs.readFile(path.join(root, "candidate.md"), "utf8"), "recoverable candidate");
  assert.equal(await fs.readFile(path.join(root, "target.md"), "utf8"), "intervening target");
});

test("atomic exchange preserves both byte sequences and reports durability conservatively", async (t) => {
  const root = await createSyntheticRoot(t);
  const safeFs = createSafeFilesystem(root);
  await fs.writeFile(path.join(root, "a.md"), "bytes A");
  await fs.writeFile(path.join(root, "b.md"), "bytes B");

  assert.deepEqual(await safeFs.exchangeEntries("a.md", "b.md"), {
    atomic: true,
    mutationState: "applied",
    durability: "unknown",
  });
  assert.equal(await fs.readFile(path.join(root, "a.md"), "utf8"), "bytes B");
  assert.equal(await fs.readFile(path.join(root, "b.md"), "utf8"), "bytes A");
});

test("exchange remains one RENAME_SWAP syscall with no ordinary rename fallback", async () => {
  const source = await fs.readFile(nativeSourcePath, "utf8");
  const syscallSites = source.match(/result = renameatx_np\(/g) || [];
  assert.equal(syscallSites.length, 1);
  assert.match(source, /RENAME_SWAP/);
  assert.doesNotMatch(source, /\b(?:rename|renameat)\s*\(/);
  assert.doesNotMatch(source, /\bcopyfile\s*\(/);
});

test("exclusive move succeeds and reports the namespace result", async (t) => {
  const root = await createSyntheticRoot(t);
  const safeFs = createSafeFilesystem(root);
  await fs.writeFile(path.join(root, "source.md"), "move bytes");

  const result = await safeFs.moveExclusive("source.md", "destination.md");
  assert.equal(result.mutationState, "applied");
  assert.equal(result.durability, "unknown");
  assert.equal(await fs.readFile(path.join(root, "destination.md"), "utf8"), "move bytes");
  await assert.rejects(fs.access(path.join(root, "source.md")));
});

test("executor rejection proven before helper start is not_applied", async () => {
  const safeFs = createSafeFilesystem("/synthetic/root", {
    async execute() {
      throw new SafeFilesystemExecutionError(false);
    },
  });

  await captureSafeFilesystemError(
    safeFs.publishExclusive("candidate.md", "target.md"),
    SAFE_FILESYSTEM_ERROR_CODES.OPERATION_FAILED,
    { mutationState: "not_applied", durability: "not_attempted" },
  );
});

test("real spawn failure is proven not_applied by the command executor", async (t) => {
  const root = await createSyntheticRoot(t);
  const missingHelper = path.join(root, "missing-native-helper");
  const safeFs = new MacOSSafeFilesystem({
    rootPath: root,
    helperExecutable: missingHelper,
    executor: createSafeFilesystemCommandExecutor(missingHelper),
  });

  await captureSafeFilesystemError(
    safeFs.publishExclusive("candidate.md", "target.md"),
    SAFE_FILESYSTEM_ERROR_CODES.OPERATION_FAILED,
    { mutationState: "not_applied", durability: "not_attempted" },
  );
});

test("executor timeout after helper start is unknown", async () => {
  const safeFs = createSafeFilesystem("/synthetic/root", {
    async execute() {
      throw new SafeFilesystemExecutionError(true);
    },
  });

  await captureSafeFilesystemError(
    safeFs.publishExclusive("candidate.md", "target.md"),
    SAFE_FILESYSTEM_ERROR_CODES.OPERATION_FAILED,
    { mutationState: "unknown", durability: "unknown" },
  );
});

test("child exit after namespace mutation but before response is unknown", async (t) => {
  const root = await createSyntheticRoot(t);
  await fs.writeFile(path.join(root, "candidate.md"), "candidate bytes");
  const safeFs = createSafeFilesystem(root, {
    async execute() {
      await fs.rename(path.join(root, "candidate.md"), path.join(root, "target.md"));
      throw new SafeFilesystemExecutionError(true);
    },
  });

  await captureSafeFilesystemError(
    safeFs.publishExclusive("candidate.md", "target.md"),
    SAFE_FILESYSTEM_ERROR_CODES.OPERATION_FAILED,
    { mutationState: "unknown", durability: "unknown" },
  );
  assert.equal(await fs.readFile(path.join(root, "target.md"), "utf8"), "candidate bytes");
});

test("truncated JSON after mutation is unknown", async (t) => {
  const root = await createSyntheticRoot(t);
  await fs.writeFile(path.join(root, "candidate.md"), "candidate bytes");
  const safeFs = createSafeFilesystem(root, {
    async execute() {
      await fs.rename(path.join(root, "candidate.md"), path.join(root, "target.md"));
      return { exitCode: 0, stdout: "{\"ok\":true", stderr: "" };
    },
  });

  await captureSafeFilesystemError(
    safeFs.publishExclusive("candidate.md", "target.md"),
    SAFE_FILESYSTEM_ERROR_CODES.OPERATION_FAILED,
    { mutationState: "unknown", durability: "unknown" },
  );
});

test("malformed JSON after mutation is unknown", async (t) => {
  const root = await createSyntheticRoot(t);
  await fs.writeFile(path.join(root, "candidate.md"), "candidate bytes");
  const safeFs = createSafeFilesystem(root, {
    async execute() {
      await fs.rename(path.join(root, "candidate.md"), path.join(root, "target.md"));
      return { exitCode: 0, stdout: "not-json", stderr: "" };
    },
  });

  await captureSafeFilesystemError(
    safeFs.publishExclusive("candidate.md", "target.md"),
    SAFE_FILESYSTEM_ERROR_CODES.OPERATION_FAILED,
    { mutationState: "unknown", durability: "unknown" },
  );
});

test("output-bound protocol failure for a mutation is unknown", async () => {
  const safeFs = createSafeFilesystem("/synthetic/root", {
    async execute() {
      return {
        exitCode: 1,
        stdout: "x".repeat(MAX_SAFE_FILESYSTEM_OUTPUT_BYTES + 1),
        stderr: "",
      };
    },
  });
  await captureSafeFilesystemError(
    safeFs.publishExclusive("candidate.md", "target.md"),
    SAFE_FILESYSTEM_ERROR_CODES.OPERATION_FAILED,
    { mutationState: "unknown", durability: "unknown" },
  );
});

test("post-mutation durability failure remains applied and is not downgraded", async (t) => {
  const root = await createSyntheticRoot(t);
  await fs.writeFile(path.join(root, "candidate.md"), "candidate bytes");
  const safeFs = createSafeFilesystem(root, {
    async execute(request) {
      return runNative(request.args, {
        env: { DOCNEST_SAFEFS_TEST_FSYNC_ERRNO: "EIO" },
      });
    },
  });

  await captureSafeFilesystemError(
    safeFs.publishExclusive("candidate.md", "target.md"),
    SAFE_FILESYSTEM_ERROR_CODES.OPERATION_FAILED,
    { mutationState: "applied", durability: "failed" },
  );
  assert.equal(await fs.readFile(path.join(root, "target.md"), "utf8"), "candidate bytes");
});

test("non-symlink parent substitution cannot create false directory-sync evidence", async (t) => {
  const root = await createSyntheticRoot(t);
  const managed = path.join(root, "managed");
  const detached = path.join(root, "managed-before");
  await fs.mkdir(managed);
  await fs.writeFile(path.join(managed, "candidate.md"), "old candidate remains");

  const response = await runPausedMutation([
    "publish-exclusive",
    root,
    "managed/candidate.md",
    "managed/target.md",
  ], async () => {
    await fs.rename(managed, detached);
    await fs.mkdir(managed);
    await fs.writeFile(path.join(managed, "candidate.md"), "new candidate");
  });
  const body = parseNative(response);

  assert.equal(response.exitCode, 0);
  assert.equal(body.mutationState, "applied");
  assert.equal(body.durability, "unknown");
  assert.equal(Object.hasOwn(body, "parentDirectoriesSynced"), false);
  assert.equal(await fs.readFile(path.join(managed, "target.md"), "utf8"), "new candidate");
  assert.equal(await fs.readFile(path.join(detached, "candidate.md"), "utf8"), "old candidate remains");
});

test("source replacement after inspection reports applied identity change", async (t) => {
  const root = await createSyntheticRoot(t);
  await fs.writeFile(path.join(root, "source.md"), "original source");

  const response = await runPausedMutation([
    "publish-exclusive",
    root,
    "source.md",
    "destination.md",
  ], async () => {
    await fs.rename(path.join(root, "source.md"), path.join(root, "original.md"));
    await fs.writeFile(path.join(root, "source.md"), "replacement source");
  }, "after_inspection");
  const body = parseNative(response);

  assert.equal(response.exitCode, 1);
  assert.equal(body.code, "IDENTITY_CHANGED");
  assert.equal(body.mutationState, "applied");
  assert.equal(body.durability, "unknown");
  assert.equal(await fs.readFile(path.join(root, "original.md"), "utf8"), "original source");
  assert.equal(await fs.readFile(path.join(root, "destination.md"), "utf8"), "replacement source");
});

test("EINVAL from validated advanced rename flags is unsupported, not invalid input", async (t) => {
  const root = await createSyntheticRoot(t);
  await fs.writeFile(path.join(root, "source.md"), "source remains");
  const response = await runNative([
    "move-exclusive",
    root,
    "source.md",
    "destination.md",
  ], { env: { DOCNEST_SAFEFS_TEST_RENAME_ERRNO: "EINVAL" } });
  const body = parseNative(response);

  assert.equal(body.code, "UNSUPPORTED_FILESYSTEM");
  assert.equal(body.mutationState, "not_applied");
  assert.equal(await fs.readFile(path.join(root, "source.md"), "utf8"), "source remains");
});

test("EINVAL from O_RESOLVE_BENEATH path open is unsupported", async (t) => {
  const root = await createSyntheticRoot(t);
  await fs.writeFile(path.join(root, "source.md"), "source remains");
  const response = await runNative([
    "move-exclusive",
    root,
    "source.md",
    "destination.md",
  ], { env: { DOCNEST_SAFEFS_TEST_OPENAT_ERRNO: "EINVAL" } });
  const body = parseNative(response);

  assert.equal(body.code, "UNSUPPORTED_FILESYSTEM");
  assert.equal(body.mutationState, "not_applied");
});

test("EINVAL from the post-mutation directory sync is unsupported but still applied", async (t) => {
  const root = await createSyntheticRoot(t);
  await fs.writeFile(path.join(root, "source.md"), "source moves");
  const response = await runNative([
    "move-exclusive",
    root,
    "source.md",
    "destination.md",
  ], { env: { DOCNEST_SAFEFS_TEST_FSYNC_ERRNO: "EINVAL" } });
  const body = parseNative(response);

  assert.equal(body.code, "UNSUPPORTED_FILESYSTEM");
  assert.equal(body.mutationState, "applied");
  assert.equal(body.durability, "failed");
  assert.equal(await fs.readFile(path.join(root, "destination.md"), "utf8"), "source moves");
});

test("ENOTSUP, EOPNOTSUPP, and EXDEV remain unsupported without fallback", async (t) => {
  const root = await createSyntheticRoot(t);

  for (const injected of ["ENOTSUP", "EOPNOTSUPP", "EXDEV"]) {
    await fs.writeFile(path.join(root, "source.md"), `source:${injected}`);
    const response = await runNative([
      "move-exclusive",
      root,
      "source.md",
      "destination.md",
    ], { env: { DOCNEST_SAFEFS_TEST_RENAME_ERRNO: injected } });
    const body = parseNative(response);
    assert.equal(body.code, "UNSUPPORTED_FILESYSTEM");
    assert.equal(body.mutationState, "not_applied");
    assert.equal(body.durability, "not_attempted");
    assert.equal(await fs.readFile(path.join(root, "source.md"), "utf8"), `source:${injected}`);
    await assert.rejects(fs.access(path.join(root, "destination.md")));
  }
});

test("structurally invalid direct native request is INVALID_ARGUMENT before mutation", async (t) => {
  const root = await createSyntheticRoot(t);
  await fs.writeFile(path.join(root, "source.md"), "inside");
  const response = await runNative(["move-exclusive", root, "source.md", "a/../b"]);
  const body = parseNative(response);

  assert.equal(response.exitCode, 64);
  assert.equal(body.code, "INVALID_ARGUMENT");
  assert.equal(body.mutationState, "not_applied");
  assert.equal(body.durability, "not_attempted");
});

test("canonical POSIX relative paths, NFC Unicode, colons, and .docnest are accepted", async (t) => {
  const root = await createSyntheticRoot(t);
  await fs.mkdir(path.join(root, "nested"));
  await fs.mkdir(path.join(root, ".docnest"));
  await fs.writeFile(path.join(root, "normal.md"), "normal");
  await fs.writeFile(path.join(root, "nested", "page.md"), "nested");
  await fs.writeFile(path.join(root, "é.md"), "unicode");
  await fs.writeFile(path.join(root, "report:2026.md"), "colon");
  await fs.writeFile(path.join(root, ".docnest", "manifest.json"), "{}");
  const safeFs = createSafeFilesystem(root);

  for (const accepted of [
    "normal.md",
    "nested/page.md",
    "é.md",
    "report:2026.md",
    ".docnest/manifest.json",
  ]) {
    assert.equal((await safeFs.inspectEntry(accepted)).exists, true);
  }
});

test("noncanonical relative paths are rejected before native execution", async () => {
  let executions = 0;
  const safeFs = createSafeFilesystem("/synthetic/root", {
    async execute() {
      executions += 1;
      throw new Error("must not execute");
    },
  });
  const overPathMax = "a".repeat(NATIVE_PATH_MAX_BYTES);
  const rejected = [
    "",
    "a\\b",
    "a//b",
    "a/./b",
    "a/../b",
    "../b",
    "/absolute.md",
    "trailing/",
    "C:/absolute.md",
    "\\\\server\\share",
    "file://absolute/path",
    "file:/absolute/path",
    "control\u0001.md",
    "e\u0301.md",
    overPathMax,
    "\ud800.md",
  ];

  for (const candidate of rejected) {
    await captureSafeFilesystemError(
      safeFs.inspectEntry(candidate),
      SAFE_FILESYSTEM_ERROR_CODES.INVALID_ARGUMENT,
      { mutationState: "not_applied", durability: "not_attempted" },
    );
  }
  assert.equal(executions, 0);
});

test("native structural path checks independently reject escape syntax", async (t) => {
  const root = await createSyntheticRoot(t);
  await fs.writeFile(path.join(root, "source.md"), "inside");
  for (const unsafe of [
    "../outside.md",
    "/absolute.md",
    "a/./b",
    "a//b",
    "a/../b",
    "trailing/",
    "a\\b",
    "C:/absolute.md",
    "file://absolute/path",
    "file:/absolute/path",
  ]) {
    const response = await runNative(["move-exclusive", root, "source.md", unsafe]);
    assert.equal(response.exitCode, 64);
    assert.equal(parseNative(response).code, "INVALID_ARGUMENT");
  }
  assert.equal(await fs.readFile(path.join(root, "source.md"), "utf8"), "inside");
});

test("symlink leaf misuse is rejected without touching its outside target", async (t) => {
  const root = await createSyntheticRoot(t);
  const outsideRoot = await createSyntheticRoot(t, "docnest-native-safe-fs-outside-");
  const sentinel = path.join(outsideRoot, "sentinel.md");
  await fs.writeFile(sentinel, "outside sentinel");
  await fs.symlink(sentinel, path.join(root, "candidate-link"));

  const response = await runNative(["publish-exclusive", root, "candidate-link", "target.md"]);
  const body = parseNative(response);
  assert.notEqual(response.exitCode, 0);
  assert.equal(body.code, "PATH_UNSAFE");
  assert.equal(body.mutationState, "not_applied");
  assert.equal(await fs.readFile(sentinel, "utf8"), "outside sentinel");
  await assert.rejects(fs.access(path.join(root, "target.md")));
});

test("directory component changed to a symlink cannot escape the root", async (t) => {
  const root = await createSyntheticRoot(t);
  const outsideRoot = await createSyntheticRoot(t, "docnest-native-safe-fs-outside-");
  const managed = path.join(root, "managed");
  const detached = path.join(root, "managed-original");
  const sentinel = path.join(outsideRoot, "target.md");
  await fs.mkdir(managed);
  await fs.writeFile(path.join(managed, "candidate.md"), "candidate remains");
  await fs.writeFile(sentinel, "outside sentinel");

  const response = await runPausedMutation([
    "publish-exclusive",
    root,
    "managed/candidate.md",
    "managed/target.md",
  ], async () => {
    await fs.rename(managed, detached);
    await fs.symlink(outsideRoot, managed);
  });

  assert.equal(response.exitCode, 1);
  assert.equal(parseNative(response).code, "PATH_UNSAFE");
  assert.equal(await fs.readFile(sentinel, "utf8"), "outside sentinel");
  assert.equal(await fs.readFile(path.join(detached, "candidate.md"), "utf8"), "candidate remains");
});

test("malformed helper requests stay private and structured", async (t) => {
  const root = await createSyntheticRoot(t);
  const privateBytes = "never emit these private bytes";
  await fs.writeFile(path.join(root, "private.md"), privateBytes);

  for (const args of [[], ["unknown", root], ["inspect", root], ["exchange", root, "private.md"]]) {
    const response = await runNative(args);
    const body = parseNative(response);
    assert.equal(response.exitCode, 64);
    assert.equal(body.code, "INVALID_ARGUMENT");
    assert.equal(body.mutationState, "not_applied");
    assert.doesNotMatch(response.stdout + response.stderr, new RegExp(privateBytes));
  }
});

test("JavaScript adapter uses direct bounded execution with shell disabled", async () => {
  let observed;
  const executor = {
    async execute(request) {
      observed = request;
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          ok: true,
          operation: "capability_check",
          capabilities: {
            exclusiveRename: "supported",
            atomicSwap: "supported",
            noFollowAny: "unknown",
            resolveBeneath: "unknown",
            rootAnchored: "supported",
          },
        }),
        stderr: "",
      };
    },
  };
  const safeFs = createSafeFilesystem("/synthetic/root", executor);

  await safeFs.checkCapabilities();
  assert.deepEqual(observed.args, ["capability", "/synthetic/root"]);
  assert.equal(observed.shell, false);
  assert.equal(observed.maxOutputBytes, MAX_SAFE_FILESYSTEM_OUTPUT_BYTES);
  assert.equal(Object.isFrozen(observed), true);
  assert.equal(Object.isFrozen(observed.args), true);
});

test("contradictory mutation state/durability pairs fail closed as unknown", async () => {
  const malformedResponses = [
    mutationErrorResponse("publish_exclusive", {
      mutationState: "not_applied",
      durability: "failed",
    }),
    mutationErrorResponse("publish_exclusive", { mutationState: "made_up" }),
    {
      exitCode: 0,
      stdout: JSON.stringify({
        ok: true,
        operation: "publish_exclusive",
        atomic: true,
        mutationState: "not_applied",
        durability: "not_attempted",
      }),
      stderr: "",
    },
  ];

  for (const response of malformedResponses) {
    const safeFs = createSafeFilesystem("/synthetic/root", {
      async execute() { return response; },
    });
    await captureSafeFilesystemError(
      safeFs.publishExclusive("candidate.md", "target.md"),
      SAFE_FILESYSTEM_ERROR_CODES.OPERATION_FAILED,
      { mutationState: "unknown", durability: "unknown" },
    );
  }
});

test("production native build contains no test-hook activation strings", async () => {
  const binary = await fs.readFile(productionHelperExecutable);
  assert.equal(binary.includes(Buffer.from("DOCNEST_SAFEFS_TEST_")), false);
});

test("mechanism exposes only empty-directory cleanup and no file deletion primitive", async () => {
  const source = await fs.readFile(nativeSourcePath, "utf8");
  assert.doesNotMatch(source, /\b(?:unlink|remove)\s*\(/);
  assert.equal(typeof MacOSSafeFilesystem.prototype.removeEmptyDirectory, "function");
  assert.equal(typeof MacOSSafeFilesystem.prototype.delete, "undefined");
  assert.equal(typeof MacOSSafeFilesystem.prototype.unlink, "undefined");
  assert.equal(typeof MacOSSafeFilesystem.prototype.remove, "undefined");
  assert.equal(typeof MacOSSafeFilesystem.prototype.publishExclusive, "function");
  assert.equal(typeof MacOSSafeFilesystem.prototype.exchangeEntries, "function");
  assert.equal(typeof MacOSSafeFilesystem.prototype.moveExclusive, "function");
});


test("empty-directory cleanup rejects files, non-empty directories, symlinks and root paths", async (t) => {
  const root = await createSyntheticRoot(t);
  const outside = await createSyntheticRoot(t);
  const safeFilesystem = createSafeFilesystem(root);
  await fs.writeFile(path.join(root, "file.md"), "local content");
  await fs.mkdir(path.join(root, "nonempty"));
  await fs.writeFile(path.join(root, "nonempty/user.txt"), "user content");
  await fs.mkdir(path.join(root, "empty"));
  await fs.mkdir(path.join(outside, "child"));
  await fs.symlink(outside, path.join(root, "escape"));
  await assert.rejects(safeFilesystem.removeEmptyDirectory("file.md"), { code: "PATH_UNSAFE" });
  await assert.rejects(safeFilesystem.removeEmptyDirectory("nonempty"), { code: "DIRECTORY_NOT_EMPTY" });
  await assert.rejects(safeFilesystem.removeEmptyDirectory("escape/child"), { code: "PATH_UNSAFE" });
  for (const invalid of [".", "..", "", "/", "../other"]) await assert.rejects(safeFilesystem.removeEmptyDirectory(invalid), { code: "INVALID_ARGUMENT" });
  assert.equal((await safeFilesystem.removeEmptyDirectory("empty")).mutationState, "applied");
  await assert.rejects(fs.stat(path.join(root, "empty")), { code: "ENOENT" });
  assert.equal(await fs.readFile(path.join(root, "file.md"), "utf8"), "local content");
  assert.equal(await fs.readFile(path.join(root, "nonempty/user.txt"), "utf8"), "user content");
  assert.equal((await fs.stat(path.join(outside, "child"))).isDirectory(), true);
  assert.equal((await fs.stat(root)).isDirectory(), true);
});
