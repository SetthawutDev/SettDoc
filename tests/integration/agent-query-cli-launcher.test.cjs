/*
 * Purpose: Checks agent query cli launcher behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const execute = promisify(execFile);
const source = path.resolve(__dirname, "../../apps/desktop/packaging/docnest");

async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "docnest-launcher-")));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const contents = path.join(root, "Moved app 文 ' $;.app/Contents"), resources = path.join(contents, "Resources");
  const launcher = path.join(resources, "bin/docnest"), entry = path.join(resources, "app/apps/cli/src/main.cjs");
  await fs.mkdir(path.dirname(launcher), { recursive: true });
  await fs.mkdir(path.dirname(entry), { recursive: true });
  await fs.mkdir(path.join(contents, "MacOS"));
  await fs.copyFile(source, launcher); await fs.chmod(launcher, 0o755);
  await fs.writeFile(entry, "synthetic script operand");
  await fs.writeFile(path.join(contents, "Info.plist"), '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>SettDoc Runtime</string></dict></plist>');
  const executable = path.join(contents, "MacOS/SettDoc Runtime");
  await fs.writeFile(executable, `#!/bin/sh
[ "$ELECTRON_RUN_AS_NODE" = 1 ] && [ "$NODE_DISABLE_COMPILE_CACHE" = 1 ] || exit 90
for name in NODE_OPTIONS NODE_PATH NODE_EXTRA_CA_CERTS NODE_V8_COVERAGE NODE_COMPILE_CACHE NODE_REDIRECT_WARNINGS NODE_DEBUG NODE_DEBUG_NATIVE ELECTRON_LOG_FILE ELECTRON_ENABLE_LOGGING; do
  /usr/bin/printenv "$name" >/dev/null && exit 91
done
printf '%s\\0' "$PWD" "$@"
exit 7
`, { mode: 0o755 });
  const invoke = async (file, args = [], env = {}) => {
    try { const result = await execute(file, args, { cwd: root, env: { PATH: "/usr/bin:/bin", ...env }, encoding: "buffer", timeout: 15000, killSignal: "SIGKILL" }); return { ...result, code: 0 }; }
    catch (error) { return { code: error.code, stdout: error.stdout, stderr: error.stderr }; }
  };
  return { root, contents, launcher, entry, executable, invoke };
}

const credential = "SYNTHETIC_CLI01FR1_LAUNCHER_CREDENTIAL";
async function shellEnvironments(root) {
  const startup = path.join(root, "startup payload.sh");
  await fs.writeFile(startup, '/usr/bin/touch "$STARTUP_MARKER"\n/usr/bin/printf "%s" "$NOTION_TOKEN" >&2\n');
  const base = { HOME: root, TMPDIR: root, NOTION_TOKEN: credential,
    PROBE_MARKER: path.join(root, "unexpected-prefix"), STARTUP_MARKER: path.join(root, "unexpected-startup"),
    FUNCTION_MARKER: path.join(root, "unexpected-function"), STARTUP_FILE: startup };
  const prefix = '$(/usr/bin/touch "$PROBE_MARKER"; /usr/bin/printf "%s" "$NOTION_TOKEN") ';
  const files = { BASH_ENV: startup, ENV: startup };
  const functions = { "BASH_FUNC_cd%%": '() { /usr/bin/touch "$FUNCTION_MARKER"; builtin cd "$@"; }' };
  const combined = { ...base, ...files, ...functions, SHELLOPTS: "verbose:xtrace", PS4: prefix };
  return { combined, cases: [
    ["prefix without tracing", { ...base, PS4: prefix }],
    ["xtrace command substitution", { ...base, SHELLOPTS: "xtrace", PS4: prefix }],
    ["verbose and parameter disclosure", { ...base, SHELLOPTS: "verbose:xtrace", PS4: '${NOTION_TOKEN} ' }],
    ["noexec must not silently skip execution", { ...base, SHELLOPTS: "noexec:xtrace", PS4: prefix }],
    ["backtick prefix", { ...base, SHELLOPTS: "xtrace", PS4: '`/usr/bin/touch "$PROBE_MARKER"; /usr/bin/printf "%s" "$NOTION_TOKEN"` ' }],
    ["startup files", { ...base, ...files }],
    ["startup filename substitution", { ...base, BASH_ENV: '$(/usr/bin/touch "$STARTUP_MARKER"; /usr/bin/printf "%s" "$STARTUP_FILE")', ENV: '$(/usr/bin/touch "$STARTUP_MARKER")' }],
    ["exported launcher builtin", { ...base, ...functions }],
    ["combined shell environment", combined],
  ] };
}
async function inventory(root, relative = "") {
  const file = path.join(root, relative), s = await fs.lstat(file, { bigint: true });
  const entries = { [relative]: { mode: String(s.mode), inode: String(s.ino), links: String(s.nlink),
    size: String(s.size), mtime: String(s.mtimeNs), ctime: String(s.ctimeNs),
    ...(s.isFile() ? { bytes: (await fs.readFile(file)).toString("base64") } : {}),
    ...(s.isSymbolicLink() ? { target: await fs.readlink(file) } : {}) } };
  if (s.isDirectory()) for (const name of (await fs.readdir(file)).sort()) Object.assign(entries, await inventory(root, path.join(relative, name)));
  return entries;
}

test("launcher blocks inherited shell startup before its first command", async (t) => {
  const f = await fixture(t), environments = await shellEnvironments(f.root);
  const args = ["search", "literal ' \" $()`; 文 *", "--project=-legacy", "--", "-keyword"];
  const before = await inventory(f.root);
  for (const [name, env] of environments.cases) await t.test(name, async () => {
    const result = await f.invoke(f.launcher, args, env);
    assert.equal(result.code, 7); assert.equal(result.stderr.length, 0, result.stderr.toString());
    assert.deepEqual(result.stdout.toString().split("\0"), [f.root, f.entry, ...args, ""]);
    assert.equal(Buffer.concat([result.stdout, result.stderr]).includes(Buffer.from(credential)), false);
    assert.deepEqual(await inventory(f.root), before);
  });
});

test("hostile startup stays safe through symlinks and native PATH lookup", async (t) => {
  const f = await fixture(t), { combined } = await shellEnvironments(f.root);
  const bin = path.join(f.root, "user bin"); await fs.mkdir(bin);
  const link = path.join(bin, "docnest"); await fs.symlink(path.relative(bin, f.launcher), link);
  const before = await inventory(f.root);
  for (const file of [link, "docnest"]) {
    const result = await f.invoke(file, ["--help"], { ...combined, PATH: `${bin}:/usr/bin:/bin` });
    assert.equal(result.code, 7); assert.equal(result.stderr.length, 0, result.stderr.toString());
    assert.deepEqual(result.stdout.toString().split("\0"), [f.root, f.entry, "--help", ""]);
    assert.deepEqual(await inventory(f.root), before);
  }
});

test("hostile startup cannot execute before an invalid bundle diagnostic", async (t) => {
  const f = await fixture(t), { combined } = await shellEnvironments(f.root);
  const copied = path.join(f.root, "standalone docnest"); await fs.copyFile(source, copied); await fs.chmod(copied, 0o755);
  const before = await inventory(f.root), result = await f.invoke(copied, ["projects", "--json"], combined);
  assert.equal(result.code, 1); assert.equal(result.stdout.length, 0);
  assert.equal(result.stderr.toString(), "[LAUNCHER_UNAVAILABLE] The installed SettDoc bundle or CLI runtime is unavailable.\n");
  assert.deepEqual(await inventory(f.root), before);
});

test("synthetic unprivileged control reproduces inherited tracing and credential disclosure", async (t) => {
  const f = await fixture(t), { cases } = await shellEnvironments(f.root);
  // Change only a disposable copy; the source launcher is never weakened by this control.
  await fs.writeFile(f.launcher, (await fs.readFile(f.launcher, "utf8")).replace(/^#![^\n]*\n/, "#!/bin/sh\n"));
  const env = cases.find(([name]) => name === "xtrace command substitution")[1];
  const result = await f.invoke(f.launcher, ["--help"], env);
  assert.equal(result.code, 7); assert.ok(result.stderr.includes(Buffer.from(credential)));
  assert.ok((await fs.stat(env.PROBE_MARKER)).isFile());
});

test("launcher resolves renamed space/Unicode bundle, preserves argv/cwd/status and clears startup writes/preloads", async (t) => {
  const f = await fixture(t), args = ["search", "literal ' \" $()`; 文 *", "--project=-legacy", "--", "-keyword"];
  const env = Object.fromEntries(["NODE_OPTIONS", "NODE_PATH", "NODE_EXTRA_CA_CERTS", "NODE_V8_COVERAGE", "NODE_COMPILE_CACHE", "NODE_REDIRECT_WARNINGS", "NODE_DEBUG", "NODE_DEBUG_NATIVE", "ELECTRON_LOG_FILE", "ELECTRON_ENABLE_LOGGING"].map((name) => [name, "poison"]));
  const result = await f.invoke(f.launcher, args, env);
  assert.equal(result.code, 7); assert.equal(result.stderr.length, 0);
  assert.deepEqual(result.stdout.toString().split("\0"), [f.root, f.entry, ...args, ""]);
});

test("launcher supports relative/absolute symlink chains and user-owned PATH lookup", async (t) => {
  const f = await fixture(t), bin = path.join(f.root, "user bin"); await fs.mkdir(bin);
  const first = path.join(bin, "docnest"), second = path.join(f.root, "second link");
  await fs.symlink("../second link", first); await fs.symlink(f.launcher, second);
  let result = await f.invoke(first, ["--help"]); assert.equal(result.code, 7); assert.equal(result.stderr.length, 0);
  result = await f.invoke("/bin/sh", ["-c", 'exec docnest "$@"', "fixture", "page", "id with spaces"], { PATH: `${bin}:/usr/bin:/bin` });
  assert.equal(result.code, 7); assert.deepEqual(result.stdout.toString().split("\0"), [f.root, f.entry, "page", "id with spaces", ""]);
});

test("launcher rejects cyclic links reached through its parent resolution", async (t) => {
  const f = await fixture(t);
  // Execute the script with a test-controlled $0; the kernel itself rejects a cyclic executable link.
  const a = path.join(f.root, "a"), b = path.join(f.root, "b"); await fs.symlink(b, a); await fs.symlink(a, b);
  const script = await fs.readFile(source, "utf8");
  const result = await f.invoke("/bin/sh", ["-c", script.replace(/^#![^\n]*\n/, ""), a]);
  assert.equal(result.code, 1); assert.equal(result.stdout.length, 0); assert.match(result.stderr.toString(), /LAUNCHER_UNAVAILABLE/);
});

for (const missing of ["entry", "executable", "plist"]) test(`launcher fails clearly when ${missing} is missing`, async (t) => {
  const f = await fixture(t);
  await fs.unlink(missing === "entry" ? f.entry : missing === "executable" ? f.executable : path.join(f.contents, "Info.plist"));
  const result = await f.invoke(f.launcher, ["--json", "projects"]);
  assert.equal(result.code, 1); assert.equal(result.stdout.length, 0); assert.match(result.stderr.toString(), /^\[LAUNCHER_UNAVAILABLE\]/);
});

test("copied launcher and unsafe executable metadata cannot escape owning bundle", async (t) => {
  const f = await fixture(t), copied = path.join(f.root, "docnest"); await fs.copyFile(source, copied); await fs.chmod(copied, 0o755);
  assert.equal((await f.invoke(copied)).code, 1);
  await fs.writeFile(path.join(f.contents, "Info.plist"), '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>../../outside</string></dict></plist>');
  const result = await f.invoke(f.launcher); assert.equal(result.code, 1); assert.equal(result.stdout.length, 0); assert.match(result.stderr.toString(), /LAUNCHER_UNAVAILABLE/);
});
