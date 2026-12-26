/*
 * Purpose: Checks read only files behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { createReadOnlyFiles } = require("../../packages/platform-macos/src/read-only-files.cjs");
const { nativeFilesystem } = require("../helpers/native-storage.cjs");

async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "docnest-read-only-")));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, "page.md"), "# Synthetic\n");
  return { root, reader: (options = {}) => createReadOnlyFiles({ rootPath: root,
    safeFilesystemFactory: nativeFilesystem, ...options }) };
}
function wrapHandle(handle, methods) {
  return new Proxy(handle, { get(target, name) {
    if (methods[name]) return methods[name].bind(null, target);
    const value = Reflect.get(target, name, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
}

test("reads verified bytes and exposes only immutable read operations", async (t) => {
  const f = await fixture(t), reader = await f.reader();
  const result = await reader.readFile("page.md", { maxBytes: 100 });
  assert.equal(result.bytes.toString(), "# Synthetic\n");
  assert.match(result.sha256, /^[a-f0-9]{64}$/);
  assert.equal(result.path, path.join(f.root, "page.md"));
  assert.equal(Object.isFrozen(reader), true);
  assert.equal(Object.isFrozen(result.identity), true);
  assert.equal(reader.writeFile, undefined);
  assert.equal((await reader.inspectFile("page.md")).bytes, undefined);
});

test("uses a supplied production helper and rejects symlinked or nonexecutable helpers", async (t) => {
  const f = await fixture(t), helperExecutable = nativeFilesystem(f.root).helperExecutable;
  const reader = await createReadOnlyFiles({ rootPath: f.root, helperExecutable });
  assert.equal((await reader.readFile("page.md", { maxBytes: 100 })).bytes.toString(), "# Synthetic\n");
  const linked = path.join(f.root, "helper-link"); await fs.symlink(helperExecutable, linked);
  await assert.rejects(createReadOnlyFiles({ rootPath: f.root, helperExecutable: linked }), { code: "INSPECTION_UNAVAILABLE" });
  const nonexecutable = path.join(f.root, "helper-file"); await fs.writeFile(nonexecutable, "not executable", { mode: 0o600 });
  await assert.rejects(createReadOnlyFiles({ rootPath: f.root, helperExecutable: nonexecutable }), { code: "INSPECTION_UNAVAILABLE" });
});

test("requires explicit bounded reads", async (t) => {
  const f = await fixture(t), reader = await f.reader();
  assert.throws(() => reader.readFile("page.md"), TypeError);
  for (const maxBytes of [0, -1, 1.5, Infinity, 64 * 1024 * 1024 + 1]) {
    await assert.rejects(reader.readFile("page.md", { maxBytes }), TypeError);
  }
  await assert.rejects(reader.readFile("page.md", { maxBytes: 2 }), { code: "RESOURCE_LIMIT" });
});

test("rejects invalid selected root paths before filesystem access", async () => {
  for (const rootPath of ["relative", "/tmp/../other", "/bad\0root", "/bad\nroot", "/bad\ud800root", " /tmp/root"]) {
    const fileSystem = new Proxy({}, { get() { assert.fail("Invalid roots must not reach filesystem access"); } });
    await assert.rejects(createReadOnlyFiles({ rootPath, fileSystem }), { code: "INVALID_PATH" });
  }
});

for (const relative of ["../page.md", "/page.md", "dir/../page.md", "dir//page.md", "./page.md",
  "dir\\page.md", "page.md/", "bad\0.md", "bad\n.md", "C:/page.md", "e\u0301.md"]) {
  test(`rejects unsafe relative path ${JSON.stringify(relative)}`, async (t) => {
    const f = await fixture(t), reader = await f.reader();
    await assert.rejects(reader.readFile(relative, { maxBytes: 100 }), { code: "INVALID_PATH" });
  });
}

test("supports canonical macOS aliases, spaces, and NFC Unicode", async (t) => {
  const f = await fixture(t);
  await fs.mkdir(path.join(f.root, "Café docs"));
  await fs.writeFile(path.join(f.root, "Café docs", "One page.md"), "hello");
  const reader = await f.reader({ rootPath: f.root.replace(/^\/private\/var\//, "/var/") });
  const child = await reader.directory("Café docs");
  assert.equal((await child.readFile("One page.md", { maxBytes: 10 })).bytes.toString(), "hello");
});

test("missing files and roots fail without creating directories", async (t) => {
  const f = await fixture(t), reader = await f.reader();
  await assert.rejects(reader.inspectFile("absent.md"), { code: "FILE_NOT_FOUND", retryable: true });
  await assert.rejects(f.reader({ rootPath: path.join(f.root, "absent") }), { code: "ROOT_UNAVAILABLE" });
  assert.deepEqual(await fs.readdir(f.root), ["page.md"]);
});

for (const kind of ["file", "parent", "root"]) test(`rejects ${kind} symlink escapes`, async (t) => {
  const f = await fixture(t);
  await fs.mkdir(path.join(f.root, "real"));
  await fs.writeFile(path.join(f.root, "real", "page.md"), "private target");
  const link = path.join(f.root, "link");
  await fs.symlink(kind === "file" ? path.join(f.root, "real", "page.md") : path.join(f.root, "real"), link);
  if (kind === "root") await assert.rejects(f.reader({ rootPath: link }), { code: "UNSAFE_PATH" });
  else {
    const reader = await f.reader();
    await assert.rejects(reader.readFile(kind === "file" ? "link" : "link/page.md", { maxBytes: 100 }), { code: "UNSAFE_PATH" });
  }
});

test("rejects hardlinks and directories as files", async (t) => {
  const f = await fixture(t), reader = await f.reader();
  await fs.link(path.join(f.root, "page.md"), path.join(f.root, "linked.md"));
  await assert.rejects(reader.readFile("linked.md", { maxBytes: 100 }), { code: "UNSAFE_PATH" });
  await fs.mkdir(path.join(f.root, "folder"));
  await assert.rejects(reader.inspectFile("folder"), { code: "UNSAFE_PATH" });
});

test("rejects FIFOs without blocking", { timeout: 10_000 }, async (t) => {
  const f = await fixture(t);
  await promisify(execFile)("/usr/bin/mkfifo", [path.join(f.root, "pipe.md")]);
  await assert.rejects((await f.reader()).readFile("pipe.md", { maxBytes: 100 }), { code: "UNSAFE_PATH" });
});

test("parent symlink swap is rejected before reading unrelated bytes", async (t) => {
  const f = await fixture(t);
  await fs.mkdir(path.join(f.root, "docs")); await fs.mkdir(path.join(f.root, "other"));
  await fs.writeFile(path.join(f.root, "docs", "one.md"), "original");
  await fs.writeFile(path.join(f.root, "other", "one.md"), "unrelated");
  let reads = 0, swapped = false;
  const reader = await f.reader({ fileSystem: { ...fs, async open(name, flags) {
    if (name.endsWith("/docs/one.md") && !swapped) {
      swapped = true;
      await fs.rename(path.join(f.root, "docs"), path.join(f.root, "old-docs"));
      await fs.symlink(path.join(f.root, "other"), path.join(f.root, "docs"));
    }
    return wrapHandle(await fs.open(name, flags), { read: (handle, ...args) => { reads++; return handle.read(...args); } });
  } } });
  await assert.rejects(reader.readFile("docs/one.md", { maxBytes: 100 }), { code: "SNAPSHOT_CHANGED", retryable: true });
  assert.equal(reads, 0);
});

for (const kind of ["symlink", "FIFO"]) test(`a final file swapped to a ${kind} before open fails without reading`, { timeout: 10_000 }, async (t) => {
  const f = await fixture(t);
  let changed = false, reads = 0;
  const reader = await f.reader({ fileSystem: { ...fs, async open(name, flags) {
    if (!changed) {
      changed = true;
      await fs.rename(name, path.join(f.root, "original.md"));
      if (kind === "symlink") await fs.symlink(path.join(f.root, "original.md"), name);
      else await promisify(execFile)("/usr/bin/mkfifo", [name]);
    }
    return wrapHandle(await fs.open(name, flags), { read: (handle, ...args) => { reads++; return handle.read(...args); } });
  } } });
  await assert.rejects(reader.readFile("page.md", { maxBytes: 100 }), (error) => ["UNSAFE_PATH", "SNAPSHOT_CHANGED"].includes(error.code));
  assert.equal(reads, 0);
});

test("root replacement before opening a file is detected", async (t) => {
  const f = await fixture(t), selected = path.join(f.root, "selected");
  await fs.mkdir(selected); await fs.writeFile(path.join(selected, "one.md"), "original");
  let changed = false, reads = 0;
  const reader = await f.reader({ rootPath: selected, fileSystem: { ...fs, async open(name, flags) {
    if (!changed) {
      changed = true;
      await fs.rename(selected, path.join(f.root, "retired")); await fs.mkdir(selected);
      await fs.writeFile(path.join(selected, "one.md"), "new file");
    }
    return wrapHandle(await fs.open(name, flags), { read: (handle, ...args) => { reads++; return handle.read(...args); } });
  } } });
  await assert.rejects(reader.readFile("one.md", { maxBytes: 100 }), { code: "SNAPSHOT_CHANGED" });
  assert.equal(reads, 0);
});

test("detects same-length in-place edits and closes descriptors", async (t) => {
  const f = await fixture(t);
  let changed = false, closes = 0;
  const reader = await f.reader({ fileSystem: { ...fs, async open(name, flags) {
    return wrapHandle(await fs.open(name, flags), {
      async read(handle, ...args) {
        const result = await handle.read(...args);
        if (!changed) { changed = true; await fs.writeFile(name, "# Different\n"); }
        return result;
      },
      close: (handle) => { closes++; return handle.close(); },
    });
  } } });
  await assert.rejects(reader.readFile("page.md", { maxBytes: 100 }), { code: "SNAPSHOT_CHANGED" });
  assert.equal(closes, 1);
});

test("caps actual bytes when the file grows after its initial stat", async (t) => {
  const f = await fixture(t);
  let changed = false, consumed = 0;
  const reader = await f.reader({ fileSystem: { ...fs, async open(name, flags) {
    return wrapHandle(await fs.open(name, flags), { async read(handle, ...args) {
      if (!changed) { changed = true; await fs.writeFile(name, Buffer.alloc(1000, 65)); }
      const result = await handle.read(...args); consumed += result.bytesRead; return result;
    } });
  } } });
  await assert.rejects(reader.readFile("page.md", { maxBytes: 20 }), { code: "RESOURCE_LIMIT" });
  assert.equal(consumed, 21);
});

test("opens only read-only nonblocking no-follow descriptors and never calls mutators", async (t) => {
  const f = await fixture(t);
  const writes = new Set(["writeFile", "mkdir", "rm", "rename", "chmod", "unlink", "appendFile", "copyFile", "truncate"]);
  let opens = 0;
  const fileSystem = new Proxy(fs, { get(target, name) {
    if (writes.has(name)) return () => assert.fail(`Unexpected mutation: ${name}`);
    if (name === "open") return async (file, flags) => {
      opens++;
      assert.equal(flags & (constants.O_WRONLY | constants.O_RDWR | constants.O_CREAT | constants.O_TRUNC | constants.O_APPEND), 0);
      assert.ok(flags & constants.O_NOFOLLOW); assert.ok(flags & constants.O_NONBLOCK);
      return fs.open(file, flags);
    };
    return target[name];
  } });
  const reader = await f.reader({ fileSystem });
  await reader.readFile("page.md", { maxBytes: 100 });
  assert.equal(opens, 1);
});

test("sanitizes permission and helper failures without falling back or compiling", async (t) => {
  const f = await fixture(t);
  const reader = await f.reader({ fileSystem: { ...fs, open: async () => { throw Object.assign(new Error("PRIVATE PATH TOKEN"), { code: "EACCES" }); } } });
  await assert.rejects(reader.readFile("page.md", { maxBytes: 100 }), (error) => {
    assert.equal(error.code, "READ_FAILED"); assert.doesNotMatch(error.message, /PRIVATE|TOKEN/); assert.equal(error.cause, undefined); return true;
  });
  await assert.rejects(createReadOnlyFiles({ rootPath: f.root, helperExecutable: path.join(f.root, "missing-helper") }), { code: "INSPECTION_UNAVAILABLE" });
  assert.deepEqual(await fs.readdir(f.root), ["page.md"]);
});

test("rejects a replaced child directory using retained parent evidence", async (t) => {
  const f = await fixture(t);
  await fs.mkdir(path.join(f.root, "docs")); await fs.writeFile(path.join(f.root, "docs", "one.md"), "one");
  const reader = await f.reader(), child = await reader.directory("docs");
  await fs.rename(path.join(f.root, "docs"), path.join(f.root, "old"));
  await fs.mkdir(path.join(f.root, "docs")); await fs.writeFile(path.join(f.root, "docs", "one.md"), "two");
  await assert.rejects(child.readFile("one.md", { maxBytes: 100 }), { code: "SNAPSHOT_CHANGED", retryable: true });
});
