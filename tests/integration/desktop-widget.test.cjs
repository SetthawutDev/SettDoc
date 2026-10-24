"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { aggregateWidgetStatus } = require("../../code/apps/desktop/main/src/widget-status.cjs");
const { validateWidgetSnapshot } = require("../../code/packages/shared-contracts/src/widget-status.cjs");
const { readWidgetProject } = require("../../code/apps/desktop/main/src/widget-project-reader.cjs");
const { createWidgetController } = require("../../code/apps/desktop/main/src/widget-controller.cjs");
const { createWidgetPublisher } = require("../../code/apps/desktop/main/src/widget-publisher.cjs");
const { createConfiguredWidgetBridge } = require("../../code/apps/desktop/main/src/widget-integration.cjs");
const { stateChanged, subscribeStateChanges } = require("../../code/packages/storage/src/state-observer.cjs");
const { SettingsRepository } = require("../../code/packages/storage/src/settings-repository.cjs");
const { createDesktopSyncCoordinator } = require("../../code/apps/desktop/main/src/sync-coordinator.cjs");
const { memoryLatestRuns } = require("../helpers/memory-latest-runs.cjs");
const { validateConfiguration, metadata, plist } = require("../../code/apps/macos-widget/build.cjs");
const { widgetPackagingPlan } = require("../../code/apps/macos-widget/packaging-integration.cjs");
const time = "2026-10-24T10:42:00.000Z", start = "2026-10-24T10:41:00.000Z", now = "2026-10-24T10:45:00.000Z";
const registered = (id = "a") => ({ rootPageId: id, paused: false, relativeMirrorFolder: id });
const run = (outcome = "success") => ({ mode: "full", outcome, startedAt: start, completedAt: time, summary: {} });
const project = () => ({ known: true, hasCommittedState: true, activity: "idle", hasUnresolvedConflict: false,
  lastSuccessfulSyncAt: time, latestResult: run() });
const settings = (projects = [registered()]) => ({ projects, globallyPaused: false, connection: { status: "connected" } });
const aggregate = (changes = {}) => aggregateWidgetStatus({ settings: settings(), projects: [project()], now, ...changes });

for (const [name, context, expected] of [
  ["no configuration", { settings: settings([]), projects: [] }, "not_configured"],
  ["one successful content run", {}, "synced"],
  ["multiple successful content runs", { settings: settings([registered(), registered("b")]), projects: [project(), project()] }, "synced"],
  ["active synchronization", { projects: [{ ...project(), activity: "syncing" }] }, "syncing"],
  ["active cancellation", { projects: [{ ...project(), activity: "canceling" }] }, "syncing"],
  ["newer failure", { projects: [{ ...project(), latestResult: run("failed") }] }, "error"],
  ["partial result", { projects: [{ ...project(), latestResult: run("partial_success") }] }, "attention"],
  ["unresolved conflict after success", { projects: [{ ...project(), hasUnresolvedConflict: true }] }, "attention"],
  ["global pause", { settings: { ...settings(), globallyPaused: true } }, "paused"],
  ["individual pause", { settings: settings([{ ...registered(), paused: true }]) }, "paused"],
  ["never synchronized", { projects: [{ ...project(), latestResult: null, lastSuccessfulSyncAt: null, hasCommittedState: false }] }, "not_synced"],
  ["cancellation", { projects: [{ ...project(), latestResult: run("canceled") }] }, "not_synced"],
  ["hierarchy-only success cannot clear older content uncertainty", { projects: [{ ...project(), latestResult: { ...run(), mode: "refresh_hierarchy" } }] }, "not_synced"],
  ["missing durable content evidence", { projects: [{ ...project(), lastSuccessfulSyncAt: null }] }, "not_synced"],
  ["unknown conflict metadata", { projects: [{ ...project(), hasUnresolvedConflict: undefined }] }, "unavailable"],
  ["corrupt metadata", { projects: [{ ...project(), known: false }] }, "unavailable"],
  ["missing completion timestamp", { projects: [{ ...project(), latestResult: { ...run(), completedAt: null } }] }, "unavailable"],
  ["invalid historical timestamp", { projects: [{ ...project(), lastSuccessfulSyncAt: "yesterday" }] }, "unavailable"],
  ["future terminal run", { projects: [{ ...project(), latestResult: { ...run(), completedAt: "2030-01-01T00:00:00.000Z" } }] }, "unavailable"],
  ["operational storage failure", { operationalError: true }, "error"],
  ["active work precedes pause", { settings: { ...settings(), globallyPaused: true }, projects: [{ ...project(), activity: "syncing" }] }, "syncing"],
  ["pause precedes historical failure", { settings: { ...settings(), globallyPaused: true }, projects: [{ ...project(), latestResult: run("failed") }] }, "paused"],
  ["failure precedes conflict", { projects: [{ ...project(), latestResult: run("failed"), hasUnresolvedConflict: true }] }, "error"],
  ["closed application cannot claim active work", { applicationState: "closed", projects: [{ ...project(), activity: "syncing" }] }, "unavailable"],
]) test(`widget status: ${name}`, () => assert.equal(aggregate(context).status, expected));

test("failed/canceled/partial runs do not advance last successful time", () => {
  const older = "2026-10-23T10:00:00.000Z";
  for (const outcome of ["failed", "canceled", "partial_success"]) {
    assert.equal(aggregate({ projects: [{ ...project(), lastSuccessfulSyncAt: older, latestResult: run(outcome) }] }).lastSuccessfulSyncAt, older);
    assert.equal(aggregate({ projects: [{ ...project(), latestResult: run(outcome) }] }).lastSuccessfulSyncAt, null);
  }
});

test("registered-project filtering and removed project counts are authoritative", () => {
  const remaining = aggregate({ settings: settings([registered("remaining")]), projects: [{ ...project(), lastSuccessfulSyncAt: null, latestResult: null, hasCommittedState: false }] });
  assert.equal(remaining.projectCount, 1);
  assert.equal(remaining.status, "not_synced");
  assert.equal(remaining.lastSuccessfulSyncAt, null);
  assert.equal(aggregate({ settings: settings([]), projects: [] }).projectCount, 0);
});

test("widget schema rejects unknown fields, incompatible versions and invalid values", () => {
  const snapshot = aggregate();
  for (const invalid of [{ ...snapshot, token: "secret" }, { ...snapshot, content: "documentation" },
    { ...snapshot, schemaVersion: 2 }, { ...snapshot, projectCount: -1 }, { ...snapshot, projectCount: 1.5 },
    { ...snapshot, status: "connected" }, { ...snapshot, lastSuccessfulSyncAt: "tomorrow" },
    { ...snapshot, generatedAt: null }, { ...snapshot, validUntil: snapshot.generatedAt },
    { ...snapshot, lastSuccessfulSyncAt: null }, { ...snapshot, applicationState: "unknown" }]) {
    assert.throws(() => validateWidgetSnapshot(invalid));
  }
  assert.deepEqual(JSON.parse(JSON.stringify(snapshot)), snapshot);
});

async function directory(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-widget-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}
function manifest() {
  return { version: 1, pages: [], projects: [{ projectId: "a", rootPageId: "a", authoritativeHierarchy: [], content: [],
    lastSuccessfulSyncAt: time, lastHierarchyDiscovery: null, lastFullReconciliationAt: null, fullReconciliationGeneration: 0 }] };
}

test("read-only metadata projection uses existing schema and detects conflicts without reading documents", async t => {
  const root = await directory(t), folder = path.join(root, "a/.docnest");
  await fs.mkdir(folder, { recursive: true });
  await fs.mkdir(path.join(folder, "transactions"));
  await fs.writeFile(path.join(root, "a/document.md"), "private document that must not be exported");
  const value = manifest(), hash = "a".repeat(64);
  value.pages.push({ projectId: "a", pageId: "p", ownershipId: "owned", targetRelativePath: "document.md", generatedHash: hash,
    conflict: { state: "unresolved", ownershipId: "owned", generatedHash: hash, observedLocalHash: "b".repeat(64), observedAssets: [] } });
  await fs.writeFile(path.join(folder, "manifest.json"), JSON.stringify(value));
  const before = await fs.readFile(path.join(folder, "manifest.json"), "utf8");
  const summary = await readWidgetProject({ mainFolder: root }, registered());
  assert.deepEqual(summary, { known: true, hasCommittedState: true, lastSuccessfulSyncAt: time, hasUnresolvedConflict: true });
  assert.equal(await fs.readFile(path.join(folder, "manifest.json"), "utf8"), before);
  assert.equal(JSON.stringify(summary).includes("private"), false);
  await fs.writeFile(path.join(folder, "page-commit.lock"), "pending");
  await assert.rejects(readWidgetProject({ mainFolder: root }, registered()));
});

test("missing metadata creates no directories; invalid metadata and symlinked roots are refused", async t => {
  const root = await directory(t);
  const initial = await readWidgetProject({ mainFolder: root }, registered());
  assert.equal(initial.hasCommittedState, false);
  assert.deepEqual(await fs.readdir(root), []);
  await fs.mkdir(path.join(root, "outside"));
  await fs.symlink(path.join(root, "outside"), path.join(root, "a"));
  await assert.rejects(readWidgetProject({ mainFolder: root }, registered()));
  await assert.rejects(readWidgetProject({ mainFolder: root }, { ...registered(), relativeMirrorFolder: "../escape" }));
});

test("retained completed transaction history is valid; incomplete history prevents a success claim", async t => {
  const root = await directory(t), folder = path.join(root, "a/.docnest");
  const transaction = path.join(folder, "transactions/tx-observed");
  await fs.mkdir(transaction, { recursive: true });
  await fs.mkdir(path.join(folder, "quarantine"));
  await fs.writeFile(path.join(folder, "quarantine/archived-object"), "private retained bytes");
  await fs.writeFile(path.join(folder, "manifest.json"), JSON.stringify(manifest()));
  const base = { schemaVersion: 1, transactionId: "tx-observed", recordSequence: 1,
    operation: "manifest_create", projectId: "a", pageId: null, ownershipGeneration: "generation",
    paths: { manifestRelativePath: ".docnest/manifest.json", candidateRelativePath: ".docnest/quarantine/tx-observed-manifest.json" },
    expectedPriorEvidence: null, candidateEvidence: { sha256: "a".repeat(64), identity: { type: "file", device: "1", inode: "2", size: "3" } },
    phase: "prepared", mutationState: "not_applied", durability: "not_attempted" };
  await fs.writeFile(path.join(transaction, "0001-prepared.json"), JSON.stringify(base));
  await assert.rejects(readWidgetProject({ mainFolder: root }, registered()));
  await fs.writeFile(path.join(transaction, "0002-mutation_applied.json"), JSON.stringify({ ...base, recordSequence: 2,
    phase: "mutation_applied", mutationState: "applied", durability: "unknown" }));
  await fs.writeFile(path.join(transaction, "0003-manifest_advanced.json"), JSON.stringify({ ...base, recordSequence: 3,
    phase: "manifest_advanced", mutationState: "applied", durability: "unknown" }));
  const observed = await readWidgetProject({ mainFolder: root }, registered());
  assert.equal(observed.hasCommittedState, true);
  assert.equal(observed.lastSuccessfulSyncAt, time);
  assert.equal(JSON.stringify(observed).includes("private"), false);
});

test("publisher validates before sending only an allowlisted snapshot over stdin", async () => {
  let received;
  const publisher = createWidgetPublisher({ executable: "/trusted/helper", execute: (exe, args, options, callback) => {
    assert.equal(exe, "/trusted/helper"); assert.deepEqual(args, []); assert.equal(options.shell, false);
    return { stdin: { on() {}, end(text) { received = JSON.parse(text); queueMicrotask(() => callback(null)); } } };
  } });
  await publisher.publish(aggregate());
  assert.deepEqual(received, aggregate());
  assert.throws(() => publisher.publish({ ...aggregate(), localPath: "/private/docs" }));
});

test("controller publishes state changes, deduplicates reloads, and emits historical closed state", async t => {
  const root = await directory(t), snapshots = [];
  let current = { ...settings(), mainFolder: root }, summary = project();
  const controller = createWidgetController({ repository: { load: async () => current },
    coordinator: { isRunning: () => true, isStorageChanging: () => false, getProjectState: () => summary },
    readProject: async () => summary, publisher: { publish: async snapshot => snapshots.push(snapshot) }, clock: () => now });
  await controller.start();
  assert.equal(snapshots.at(-1).status, "synced");
  await controller.refresh();
  assert.equal(snapshots.length, 1);
  summary = { ...summary, activity: "syncing" };
  stateChanged(); await controller.refresh();
  assert.equal(snapshots.at(-1).status, "syncing");
  current = { ...current, projects: [] };
  await controller.refresh();
  assert.equal(snapshots.at(-1).projectCount, 0);
  await controller.close();
  assert.equal(snapshots.at(-1).applicationState, "closed");
  assert.equal(snapshots.at(-1).status, "not_configured");
});

test("failed publication and unreadable authoritative state never fail app operation", async () => {
  const controller = createWidgetController({ repository: { load: async () => { throw Error("private data"); } },
    coordinator: {}, publisher: { publish: async snapshot => { assert.equal(snapshot.status, "unavailable"); assert.equal(snapshot.projectCount, null); throw Error("unavailable"); } }, clock: () => now });
  await controller.start(); await controller.close();
});

test("settings and active/terminal coordinator transitions emit invalidations; restart restores results", async t => {
  const root = await directory(t), repository = new SettingsRepository({ stateDirectory: root });
  let events = 0;
  const unsubscribe = subscribeStateChanges(() => events++);
  t.after(unsubscribe);
  await repository.addProject({ rootPageId: "a", rootPageUrl: "https://www.notion.so/a", displayTitle: "Synthetic", relativeMirrorFolder: "a", paused: false });
  assert.ok(events > 0);
  let finish;
  const latest = memoryLatestRuns();
  const coordinator = createDesktopSyncCoordinator({ stateDirectory: root, repository, latestRunRepository: latest,
    runtime: { runProject: () => new Promise(resolve => { finish = resolve; }), beginStorageChange: () => ({ wait: async () => {} }) } });
  await coordinator.initialize();
  const before = events, pending = coordinator.runProject({ projectKey: "a", mode: "full" });
  assert.ok(events > before);
  await Promise.resolve(); await Promise.resolve();
  finish({ outcome: "success", summary: {} }); await pending;
  assert.equal(coordinator.getProjectState("a").latestResult.outcome, "success");
  assert.ok(events > before + 1);
  const restarted = createDesktopSyncCoordinator({ stateDirectory: root, repository, latestRunRepository: latest, runtime: {} });
  await restarted.initialize();
  assert.equal(restarted.getProjectState("a").activity, "idle");
  assert.equal(restarted.getProjectState("a").latestResult.outcome, "success");
});

test("unsigned development has no widget bridge and unapproved configuration fails closed", async () => {
  assert.equal(await createConfiguredWidgetBridge({ app: { isPackaged: false } }), null);
  assert.throws(() => validateConfiguration(require("../../code/apps/macos-widget/configuration.example.json")), /NEEDS_REVIEW/);
  const config = { approval: "OWNER_APPROVED", teamIdentifier: "TESTTEAM01", hostBundleIdentifier: "invalid.test.host",
    widgetBundleIdentifier: "invalid.test.host.widget", bridgeBundleIdentifier: "invalid.test.host.bridge", appGroupIdentifier: "TESTTEAM01.test", urlScheme: "docnest-fixture-only" };
  const meta = metadata(config), plan = widgetPackagingPlan(config, "/temporary/native-output");
  assert.equal(meta.widget.NSExtension.NSExtensionPointIdentifier, "com.apple.widgetkit-extension");
  assert.equal(meta.sandboxEntitlements["com.apple.security.app-sandbox"], true);
  assert.equal(plan.builderFragment.extraFiles[0].to, "PlugIns/DocNestWidget.appex");
  assert.equal(plan.status, "NEEDS_REVIEW");
  assert.match(plist(meta.widget), /DocNestOpenURL/);
});
