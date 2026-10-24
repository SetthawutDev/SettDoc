"use strict";
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const { execFile, spawn } = require("node:child_process");
const { promisify } = require("node:util");
const { compileSources } = require("../../code/apps/macos-widget/build.cjs");
const { validateWidgetSnapshot, STATUSES } = require("../../code/packages/shared-contracts/src/widget-status.cjs");
const run = promisify(execFile);
const root = path.resolve(__dirname, "../..");
async function validateNative() {
  const output = process.argv[2] ? path.resolve(process.argv[2]) : await fs.mkdtemp(path.join(os.tmpdir(), "docnest-widget-validation-"));
  const base = { schemaVersion: 1, status: "synced", projectCount: 3, lastSuccessfulSyncAt: "2026-10-24T10:42:00.000Z",
    generatedAt: "2026-10-24T10:45:00.000Z", validUntil: "2026-10-24T10:50:00.000Z", applicationState: "running" };
  const fixtures = STATUSES.map(status => ({ name: status, raw: JSON.stringify({ ...base, status,
    ...(status === "not_configured" ? { projectCount: 0, lastSuccessfulSyncAt: null } : {}) }), valid: true }));
  fixtures.push({ name: "closed", raw: JSON.stringify({ ...base, applicationState: "closed" }), valid: true });
  for (const [name, change] of Object.entries({ version: { schemaVersion: 2 }, token: { token: "synthetic-secret" }, content: { content: "private fixture text" },
    path: { localPath: "/private/fixture" }, status: { status: "connected" }, negative: { projectCount: -1 }, fraction: { projectCount: 1.5 },
    boolean: { projectCount: true }, missingSuccess: { lastSuccessfulSyncAt: null }, invalidTime: { generatedAt: "yesterday" },
    futureSuccess: { lastSuccessfulSyncAt: "2030-01-01T00:00:00.000Z" }, invalidLease: { validUntil: base.generatedAt },
    closedSyncing: { applicationState: "closed", status: "syncing" } })) {
    fixtures.push({ name, raw: JSON.stringify({ ...base, ...change }), valid: false });
  }
  fixtures.push({ name: "fallback", raw: JSON.stringify({ ...base, status: "unavailable", projectCount: null, lastSuccessfulSyncAt: null }), valid: true });
  fixtures.push({ name: "missingNullableKey", raw: JSON.stringify({ ...base, lastSuccessfulSyncAt: undefined }), valid: false });
  for (const fixture of fixtures) {
    let valid = true;
    try { validateWidgetSnapshot(JSON.parse(fixture.raw)); } catch { valid = false; }
    assert.equal(valid, fixture.valid, fixture.name);
  }
  const fixturePath = path.join(output, "schema-fixtures.json");
  await fs.writeFile(fixturePath, JSON.stringify(fixtures));
  // Test-only identifiers: never registered, signed, installed or distributed.
  const configuration = { approval: "OWNER_APPROVED", teamIdentifier: "TESTTEAM01", hostBundleIdentifier: "invalid.fixture.host",
    widgetBundleIdentifier: "invalid.fixture.host.widget", bridgeBundleIdentifier: "invalid.fixture.host.bridge",
    appGroupIdentifier: "TESTTEAM01.fixture-only", urlScheme: "docnest-fixture-only" };
  const compiled = await compileSources({ arch: process.arch, out: output, configuration });
  const source = path.join(root, "code/apps/macos-widget/Sources");
  const executable = path.join(output, "NativeSnapshotTests");
  await run("/usr/bin/xcrun", ["swiftc", "-parse-as-library", "-warnings-as-errors", "-module-cache-path", path.join(output, "module-cache"),
    ...["WidgetSnapshot", "SharedContainer", "AtomicSnapshotWriter"].map(file => path.join(source, file + ".swift")),
    path.join(__dirname, "NativeSnapshotTests.swift"), "-Xlinker", "-sectcreate", "-Xlinker", "__TEXT", "-Xlinker", "__info_plist",
    "-Xlinker", path.join(output, "Bridge-Info.plist"), "-o", executable]);
  const result = await run(executable, [fixturePath]);
  console.log(result.stdout.trim());
  const failedClosed = await new Promise(resolve => {
    const child = spawn(compiled.bridge, [], { stdio: ["pipe", "pipe", "pipe"] });
    let error = "";
    child.stderr.on("data", chunk => { error += chunk; });
    child.on("close", code => resolve({ code, error }));
    child.stdin.on("error", () => {}); child.stdin.end(JSON.stringify(base));
  });
  assert.equal(failedClosed.code, 1);
  assert.equal(failedClosed.error.trim(), "Widget bridge unavailable.");
  const widget = await fs.readFile(path.join(source, "DocNestWidget.swift"), "utf8");
  assert.match(widget, /supportedFamilies\(\[\.systemSmall\]\)/);
  assert.match(widget, /StaticConfiguration\(/);
  assert.match(widget, /containerBackground\(/);
  assert.match(widget, /widgetURL\(/);
  assert.doesNotMatch(widget, /AppIntent|IntentConfiguration|Button\(|URLSession|systemMedium|systemLarge/);
  console.log("PASS: arm64 widget and helper compile/link; unsigned helper fails closed; Small-only/static/read-only source checks");
  console.log(`Native validation artifacts (temporary, untracked): ${output}`);
  return output;
}
module.exports = { validateNative };
if (require.main === module) validateNative().catch(error => { console.error(error.stderr || error.message); process.exitCode = 1; });
