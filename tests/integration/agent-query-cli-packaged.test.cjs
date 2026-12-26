/*
 * Purpose: Checks agent query cli packaged behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
// Opt in with an actual pack:mac artifact. No synthetic bundle can certify this suite.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { spawn } = require("node:child_process");
const { SettingsRepository } = require("../../packages/storage/src/settings-repository.cjs");
const application = process.env.DOCNEST_PACKAGED_APP;
const PROJECT = "22222222222222222222222222222222", OTHER = "33333333333333333333333333333333";
const PAGE = "11111111111111111111111111111111", ABSENT = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
let temporary, app, launcher, helper;
before(async () => {
  if (!application) return;
  assert.ok(path.isAbsolute(application), "DOCNEST_PACKAGED_APP must name an absolute real artifact");
  await fs.access(path.join(application, "Contents/Frameworks/Electron Framework.framework/Electron Framework"));
  temporary = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "docnest-installed-cli-")));
  app = path.join(temporary, "Moved SettDoc 文 ' $;.app");
  await fs.cp(application, app, { recursive: true, verbatimSymlinks: true });
  launcher = path.join(app, "Contents/Resources/bin/docnest");
  helper = path.join(app, "Contents/Resources/native/docnest-safe-filesystem");
});
after(async () => { if (temporary) await fs.rm(temporary, { recursive: true, force: true }); });
const installed = (name, fn) => test(name, { skip: !application }, fn);

function invoke(file, args, environment = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd: temporary, env: { PATH: "/usr/bin:/bin", TMPDIR: temporary, ...environment }, shell: false, stdio: ["ignore", "pipe", "pipe"] });
    const stdout = [], stderr = [];
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("Installed CLI timed out")); }, 30000);
    child.stdout.on("data", (b) => stdout.push(b)); child.stderr.on("data", (b) => stderr.push(b));
    child.on("error", (error) => { clearTimeout(timer); reject(error); });
    child.on("close", (code, signal) => { clearTimeout(timer); resolve({ code, signal, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) }); });
  });
}
async function fixture(t, ids = [PROJECT], content = "\uFEFF# Keyword 文\r\nbody keyword😀\rno LF") {
  const root = await fs.mkdtemp(path.join(temporary, "isolated QA "));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const state = path.join(root, "user-data"), mirror = path.join(root, "mirrors");
  const repository = new SettingsRepository({ stateDirectory: state }); await repository.setMainFolder(mirror);
  const projects = [];
  for (const [i, id] of ids.entries()) {
    const folder = `Project ${i}`, directory = path.join(mirror, folder), markdown = path.join(directory, "Page 文.md"), manifest = path.join(directory, ".docnest/manifest.json");
    await fs.mkdir(path.dirname(manifest), { recursive: true });
    await repository.addProject({ rootPageId: id, rootPageUrl: `https://notion.so/${id}`, displayTitle: `Synthetic ${i}`, relativeMirrorFolder: folder, paused: false });
    await fs.writeFile(markdown, content);
    await fs.writeFile(manifest, JSON.stringify({ version: 1, pages: [{ projectId: id, pageId: PAGE, targetRelativePath: "Page 文.md", generatedHash: hash(content) }] }));
    projects.push({ markdown, manifest, directory });
  }
  const query = (...args) => invoke(launcher, ["--state-dir", state, ...args]);
  return { root, state, projects, content, query };
}
async function inventory(root, relative = "") {
  const file = path.join(root, relative), s = await fs.lstat(file, { bigint: true });
  const entries = { [relative]: { mode: String(s.mode), inode: String(s.ino), device: String(s.dev), links: String(s.nlink), size: String(s.size), mtime: String(s.mtimeNs), ctime: String(s.ctimeNs), ...(s.isFile() ? { hash: hash(await fs.readFile(file)) } : {}), ...(s.isSymbolicLink() ? { target: await fs.readlink(file) } : {}) } };
  if (s.isDirectory()) for (const name of (await fs.readdir(file)).sort()) Object.assign(entries, await inventory(root, path.join(relative, name)));
  return entries;
}
function json(result, exit = 0) {
  assert.equal(result.code, exit, result.stderr.toString()); assert.equal(result.signal, null);
  assert.equal(result.stderr.length, 0, result.stderr.toString());
  const text = result.stdout.toString(); assert.ok(text.endsWith("\n")); assert.equal(text.split("\n").length, 2);
  const value = JSON.parse(text); assert.equal(value.schemaVersion, 1); return value;
}

const credential = "SYNTHETIC_CLI01FR1_PACKAGED_CREDENTIAL";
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
    ["noexec must not skip the CLI", { ...base, SHELLOPTS: "noexec:xtrace", PS4: prefix }],
    ["backtick prefix", { ...base, SHELLOPTS: "xtrace", PS4: '`/usr/bin/touch "$PROBE_MARKER"; /usr/bin/printf "%s" "$NOTION_TOKEN"` ' }],
    ["startup files", { ...base, ...files }],
    ["startup filename substitution", { ...base, BASH_ENV: '$(/usr/bin/touch "$STARTUP_MARKER"; /usr/bin/printf "%s" "$STARTUP_FILE")', ENV: '$(/usr/bin/touch "$STARTUP_MARKER")' }],
    ["exported launcher builtin", { ...base, ...functions }],
    ["combined shell environment", combined],
  ] };
}

installed("actual launcher blocks inherited shell startup before profile selection", async (t) => {
  const f = await fixture(t), { cases } = await shellEnvironments(f.root), before = await inventory(f.root);
  for (const [name, env] of cases) await t.test(name, async () => {
    // Native execution consumes the shebang; no poisoned parent shell runs first.
    const result = await invoke(launcher, ["projects", "--json"], env), value = json(result, 2);
    assert.equal(value.error.code, "PROFILE_REQUIRED"); assert.equal(value.profile, null); assert.equal(value.data, null);
    assert.equal(Buffer.concat([result.stdout, result.stderr]).includes(Buffer.from(credential)), false);
    assert.deepEqual(await inventory(f.root), before);
  });
});

installed("actual launcher preserves commands and native entry paths under combined shell and runtime poisoning", async (t) => {
  const f = await fixture(t), { combined } = await shellEnvironments(f.root);
  const poison = path.join(f.root, "poison.cjs"), marker = path.join(f.root, "unexpected-node-preload");
  await fs.writeFile(poison, `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'preloaded');`);
  const bin = path.join(f.root, "user bin"); await fs.mkdir(bin);
  const link = path.join(bin, "docnest"); await fs.symlink(path.relative(bin, launcher), link);
  const env = { ...combined, NODE_OPTIONS: `--require=${poison}`, NODE_PATH: f.root, NODE_EXTRA_CA_CERTS: poison,
    NODE_V8_COVERAGE: path.join(f.root, "coverage"), NODE_COMPILE_CACHE: path.join(f.root, "cache"),
    NODE_REDIRECT_WARNINGS: path.join(f.root, "warnings"), NODE_DEBUG: "module", NODE_DEBUG_NATIVE: "*",
    ELECTRON_ENABLE_LOGGING: "file", ELECTRON_LOG_FILE: path.join(f.root, "electron.log") };
  async function checked(file, args, environment = env, exit = 0) {
    const before = await inventory(f.root), result = await invoke(file, args, environment);
    assert.equal(result.code, exit, result.stderr.toString()); assert.equal(result.signal, null);
    assert.equal(result.stderr.length, 0, result.stderr.toString());
    assert.equal(Buffer.concat([result.stdout, result.stderr]).includes(Buffer.from(credential)), false);
    assert.deepEqual(await inventory(f.root), before); return result;
  }
  for (const args of [[], ["--help"], ["projects", "--help"]]) assert.match((await checked(launcher, args)).stdout.toString(), /settdoc/);
  assert.equal((await checked(launcher, ["--version"])).stdout.toString(), require("../../apps/desktop/package.json").version + "\n");
  const explicit = ["--state-dir", f.state];
  const projects = json(await checked(launcher, [...explicit, "projects", "--json"]));
  assert.deepEqual(projects.profile, { selection: "explicit", stateDirectory: f.state });
  assert.equal(projects.data.projects[0].projectId, PROJECT);
  assert.deepEqual((await checked(launcher, [...explicit, "page", PAGE])).stdout, Buffer.from(f.content));
  assert.equal(json(await checked(launcher, [...explicit, "page", PAGE, "--json"])).data.page.content, f.content);
  assert.equal((await checked(launcher, [...explicit, "page", PAGE, "--path"])).stdout.toString(), f.projects[0].markdown + "\n");
  assert.equal(json(await checked(launcher, [...explicit, "search", "keyword", "--json"])).data.returned, 1);
  const literal = "literal ' \" $()`; 文 *";
  const search = json(await checked(launcher, [...explicit, "search", "--json", "--", literal]));
  assert.equal(search.data.query, literal); assert.equal(search.data.returned, 0);
  for (const file of [link, "docnest"]) {
    const value = json(await checked(file, [...explicit, "search", "--json", "--", "-keyword"], { ...env, PATH: `${bin}:/usr/bin:/bin` }));
    assert.equal(value.data.query, "-keyword");
  }
  await fs.writeFile(path.join(f.state, "settings.json"), "SYNTHETIC_CORRUPT_SETTINGS");
  const failure = json(await checked(launcher, [...explicit, "projects", "--json"], env, 5), 5);
  assert.equal(failure.error.code, "INVALID_SETTINGS"); assert.equal(failure.data, null);
  assert.deepEqual(failure.profile, { selection: "explicit", stateDirectory: null });
});

installed("actual moved bundle: help/version without profile/helper and no system Node", async () => {
  const saved = helper + ".held"; await fs.rename(helper, saved);
  try {
    for (const args of [[], ["--help"], ["projects", "--help"], ["page", "--help"], ["search", "--help"], ["--version"]]) {
      const result = await invoke(launcher, args); assert.equal(result.code, 0, result.stderr.toString()); assert.equal(result.stderr.length, 0, result.stderr.toString());
      if (args[0] === "--version") assert.equal(result.stdout.toString(), require("../../apps/desktop/package.json").version + "\n");
      else assert.match(result.stdout.toString(), /settdoc/);
    }
  } finally { await fs.rename(saved, helper); }
});

installed("actual launcher preserves commands, filtering, exact raw/path bytes and JSON", async (t) => {
  const f = await fixture(t);
  const before = await inventory(f.root);
  const projects = json(await f.query("projects", "--json"));
  assert.equal(projects.data.projects[0].projectId, PROJECT); assert.deepEqual(projects.profile, { selection: "explicit", stateDirectory: f.state });
  const human = await f.query("projects"); assert.equal(human.code, 0); assert.equal(human.stderr.length, 0); assert.match(human.stdout.toString(), /Synthetic 0/);
  const raw = await f.query("page", PAGE); assert.equal(raw.code, 0); assert.equal(raw.stderr.length, 0); assert.deepEqual(raw.stdout, Buffer.from(f.content));
  const file = await f.query("page", PAGE, "--path"); assert.equal(file.code, 0); assert.equal(file.stderr.length, 0); assert.equal(file.stdout.toString(), f.projects[0].markdown + "\n");
  const page = json(await f.query("page", PAGE.toUpperCase(), `--project=${PROJECT}`, "--json"));
  assert.equal(page.data.page.content, f.content); assert.equal(page.data.page.contentHash, hash(f.content));
  const search = json(await f.query("search", "keyword", `--project=${PROJECT}`, "--limit=1", "--json"));
  assert.equal(search.data.returned, 1); assert.equal(search.data.matchedPagesRelation, "exact"); assert.equal(search.data.results[0].pageId, PAGE);
  const empty = json(await f.query("search", "literal ' \" $()`; *", "--json")); assert.equal(empty.data.returned, 0); assert.equal(empty.complete, true);
  assert.deepEqual(await inventory(f.root), before);
});

installed("actual launcher keeps explicit profiles isolated and does not fall back", async (t) => {
  const a = await fixture(t, [PROJECT], "# First profile"), b = await fixture(t, [PROJECT], "# Second profile");
  for (const f of [a, b]) assert.equal(json(await f.query("page", PAGE, "--json")).data.page.content, f.content);
  const missing = json(await invoke(launcher, ["--state-dir", path.join(a.root, "absent"), "projects", "--json"], { HOME: b.root }), 5);
  assert.equal(missing.data, null); assert.deepEqual(missing.profile, { selection: "explicit", stateDirectory: null });
  await fs.writeFile(path.join(a.state, "settings.json"), "PRIVATE_CORRUPT");
  assert.equal(json(await a.query("projects", "--json"), 5).error.code, "INVALID_SETTINGS");
});

installed("actual installed exit codes 2/3/4/5 and qualified incomplete output", async (t) => {
  const f = await fixture(t, [PROJECT, OTHER]);
  assert.equal(json(await f.query("page", "bad", "--json"), 2).error.code, "INVALID_PAGE_ID");
  assert.equal(json(await f.query("page", ABSENT, "--json"), 3).error.code, "PAGE_NOT_FOUND");
  assert.equal(json(await f.query("page", PAGE, "--json"), 4).error.code, "AMBIGUOUS_PAGE");
  await fs.unlink(f.projects[1].markdown);
  const result = json(await f.query("search", "keyword", "--json"), 5);
  assert.equal(result.error.code, "INCOMPLETE_QUERY"); assert.equal(result.complete, false); assert.equal(result.data.returned, 1); assert.equal(result.data.matchedPagesRelation, "at_least");
  await fs.writeFile(f.projects[0].markdown, "local edit");
  const unsafe = json(await f.query("page", PAGE, `--project=${PROJECT}`, "--json"), 5); assert.equal(unsafe.error.code, "CONTENT_MISMATCH"); assert.equal(unsafe.data, null);
  const noPath = await f.query("page", PAGE, `--project=${PROJECT}`, "--path"); assert.equal(noPath.code, 5); assert.equal(noPath.stdout.length, 0); assert.match(noPath.stderr.toString(), /CONTENT_MISMATCH/);
});

installed("actual owning helper only: missing/nonexecutable/symlinked/wrong CPU fail safely", async (t) => {
  const f = await fixture(t), original = await fs.readFile(helper);
  try {
    for (const mode of ["missing", "nonexecutable", "symlink", "wrong-cpu", "invalid"]) {
      await fs.rm(helper, { force: true });
      if (mode === "symlink") await fs.symlink(process.execPath, helper);
      else if (mode !== "missing") {
        const wrong = Buffer.alloc(8); wrong.writeUInt32LE(0xfeedfacf); wrong.writeUInt32LE(original.readUInt32LE(4) === 0x0100000c ? 0x01000007 : 0x0100000c, 4);
        await fs.writeFile(helper, mode === "wrong-cpu" ? wrong : mode === "invalid" ? Buffer.from("invalid") : original, { mode: mode === "nonexecutable" ? 0o644 : 0o755 });
      }
      const result = json(await f.query("projects", "--json"), 5); assert.equal(result.error.code, "INSPECTION_UNAVAILABLE"); assert.equal(result.data, null);
    }
  } finally { await fs.rm(helper, { force: true }); await fs.writeFile(helper, original, { mode: 0o755 }); }
});

installed("actual launcher ignores inherited preload, cache, coverage and file logging configuration", async (t) => {
  const f = await fixture(t), poison = path.join(f.root, "poison.cjs"), marker = path.join(f.root, "must-not-exist");
  await fs.writeFile(poison, `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'preloaded');`);
  const before = await inventory(f.root);
  const result = await invoke(launcher, ["--state-dir", f.state, "projects", "--json"], {
    NODE_OPTIONS: `--require=${poison}`, NODE_PATH: f.root, NODE_EXTRA_CA_CERTS: poison,
    NODE_V8_COVERAGE: path.join(f.root, "coverage"), NODE_COMPILE_CACHE: path.join(f.root, "cache"),
    NODE_REDIRECT_WARNINGS: path.join(f.root, "warnings"), NODE_DEBUG: "module", NODE_DEBUG_NATIVE: "*",
    ELECTRON_ENABLE_LOGGING: "file", ELECTRON_LOG_FILE: path.join(f.root, "electron.log"),
  });
  assert.equal(json(result).ok, true); assert.deepEqual(await inventory(f.root), before);
});

installed("actual launcher supports user-owned relative symlinks, PATH invocation and literal operands", async (t) => {
  const f = await fixture(t), bin = path.join(f.root, "user bin"); await fs.mkdir(bin);
  const link = path.join(bin, "docnest"); await fs.symlink(path.relative(bin, launcher), link);
  const result = await invoke("/bin/sh", ["-c", 'exec docnest "$@"', "fixture", "--state-dir", f.state, "search", "--json", "--", "-keyword"], { PATH: `${bin}:/usr/bin:/bin` });
  assert.equal(json(result).data.query, "-keyword");
});

installed("actual packaged selection stays explicit until real Electron default parity is verified", async () => {
  const value = json(await invoke(launcher, ["projects", "--json"]), 2);
  assert.equal(value.error.code, "PROFILE_REQUIRED"); assert.equal(value.profile, null);
});
