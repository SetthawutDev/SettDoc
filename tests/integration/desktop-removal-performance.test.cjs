/*
 * Purpose: Checks desktop removal performance behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createRemovalFixture } = require("../performance/r05-delete-managed-files.cjs");

test("Delete Managed Files IPC bounds full recovery scans while retaining per-page durability", async t => {
  const pages = 6, fixture = await createRemovalFixture({ pages });
  t.after(() => fixture.dispose());
  const report = await fixture.remove();
  assert.equal(report.result.status, "removed");
  assert.equal(await fixture.repository.getProject("root"), null);
  assert.ok(report.metrics["metadata.reconstruct"].calls <= 4, "full journal reconstruction must not repeat per page");
  assert.ok(report.metrics["managed.recover"].calls <= 2, "cleanup recovers once inside the outer locked recovery boundary");
  assert.equal(report.metrics["managed.manifestTransaction"].calls, pages * 2);
  assert.ok(report.metrics["metadata.writeExclusiveSynced"].calls >= pages * 11, "keep every per-page transaction/staging publication");
  assert.ok(report.metrics["handle.sync.file"].calls >= report.metrics["metadata.writeExclusiveSynced"].calls);
  assert.ok(report.metrics["handle.sync.directory"].calls >= pages * 22);
  assert.equal(report.metrics["native.move-exclusive"].calls, pages * 2, "checked moves still cover Markdown and asset participants");
  assert.equal(await fs.readFile(path.join(fixture.storageRoot, "unmanaged.txt"), "utf8"), "preserve synthetic unmanaged file");
  const manifest = JSON.parse(await fs.readFile(path.join(fixture.storageRoot, ".docnest/manifest.json"), "utf8"));
  assert.equal(manifest.pages.length, 0);
});
