/*
 * Purpose: Provides controlled automatic sync qa fixtures so safety tests do not depend on private projects or credentials.
 * Used by:
 *   - tests/integration/automatic-sync-countdown-qa.test.cjs
 *   - tests/integration/automatic-sync-countdown-regressions.test.cjs
 */
"use strict";
// QA-only instrumentation. Production modules execute unchanged; subclasses
// supply the existing engine clock seam and observe scheduler queue admission.
const fs = require("node:fs/promises");
const syncFs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const { after } = require("node:test");
const assert = require("node:assert/strict");
const { nativeFilesystem } = require("./native-storage.cjs");
const { SyncEngine } = require("../../packages/sync-core/src/sync-engine.cjs");
const { SyncScheduler, SCHEDULER_INTERVALS: I } = require("../../packages/sync-core/src/sync-scheduler.cjs");
const { SyncProjectStorage } = require("../../packages/storage/src/sync-project-storage.cjs");
const T = Date.parse("2026-11-03T00:00:00Z");
const iso = at => new Date(at).toISOString();
const observations = {};
after(async () => {
  if (process.env.DOCNEST_QA_OBSERVATIONS) await fs.writeFile(process.env.DOCNEST_QA_OBSERVATIONS, JSON.stringify(observations, null, 2) + "\n");
});
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
function loadObserved(relative, overrides, DateClass) {
  const filename = path.resolve(__dirname, relative), requireLocal = createRequire(filename), module = { exports: {} };
  vm.runInNewContext(syncFs.readFileSync(filename, "utf8"), { module, require(name) {
    const key = Object.keys(overrides).find(suffix => name.endsWith(suffix));
    return key ? overrides[key] : requireLocal(name);
  }, Date: DateClass, AbortController, Buffer, URL, URLSearchParams, process, console, setTimeout, clearTimeout }, { filename });
  return module.exports;
}
// Each scenario owns its temporary state so failures and parallel workers cannot contaminate
// another scenario.
async function fixture(t, name, count = 1) {
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "docnest-countdown-qa-")));
  let now = T, scheduler, active = 0, maxActive = 0, helperCalls = 0, pageInspections = 0, duration = 2000;
  let onFetch = async () => {};
  const events = [], holds = new Map(), fail = new Set(), calls = [], timers = new Map();
  const states = [], projects = Array.from({ length: count }, (_, i) => ({ rootPageId: `p${i}`, displayTitle: `Project ${String.fromCharCode(65 + i)}`, relativeMirrorFolder: `p${i}`, paused: false }));
  const settings = { mainFolder: directory, connection: { status: "connected" }, globallyPaused: false, projects };
  const repository = { async load() { return settings; }, async getProject(id) { return projects.find(p => p.rootPageId === id) ?? null; },
    async setGlobalPause(value) { settings.globallyPaused = value; }, async setProjectPause(id, value) { (await this.getProject(id)).paused = value; } };
  class ControlledDate extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } }
  class ClockedEngine extends SyncEngine { constructor(options) { super({ ...options, clock: () => iso(now) }); } }
  class ObservedScheduler extends SyncScheduler {
    constructor(options) { super(options); scheduler = this; }
    enqueue(project, mode, source, at) {
      const job = super.enqueue(project, mode, source, at);
      events.push({ event: "queue", project: project.projectId, mode, source, at: now, id: job.id }); return job;
    }
    async evaluateOnce() { events.push({ event: "evaluation", at: now }); return super.evaluateOnce(); }
  }
  const factory = root => {
    const native = nativeFilesystem(root);
    return new Proxy(native, { get(target, key) { const value = target[key]; return typeof value !== "function" ? value : (...args) => {
      helperCalls++;
      if (key === "inspectEntry" && typeof args[0] === "string" && /(?:\.md|\.map\.json)$/.test(args[0])) pageInspections++;
      return value.apply(target, args);
    }; } });
  };
  const { createSyncRuntime } = loadObserved("../../apps/desktop/main/src/sync-runtime.cjs", { "/sync-engine.cjs": { SyncEngine: ClockedEngine, SYNC_MODES: require("../../packages/sync-core/src/sync-engine.cjs").SYNC_MODES } }, ControlledDate);
  const { createDesktopSyncCoordinator } = loadObserved("../../apps/desktop/main/src/sync-coordinator.cjs", { "/sync-scheduler.cjs": { SyncScheduler: ObservedScheduler } }, ControlledDate);
  const storage = new SyncProjectStorage({ safeFilesystemFactory: factory, notionAuthoritative: true });
  const network = [];
  const makeRuntime = () => createSyncRuntime({ stateDirectory: path.join(directory, "state"), repository, safeFilesystemFactory: factory,
    credentialStore: { async readToken() { return "synthetic-qa-token"; } }, fetchImpl: async (url, options) => {
      assert.equal(options.method, "GET"); network.push({ url, at: now });
      const parts = new URL(url).pathname.split("/"), id = parts.at(-1) === "children" ? parts.at(-2) : parts.at(-1);
      await onFetch({ id, url, signal: options.signal });
      if (fail.has(id)) throw Object.assign(new Error("Synthetic offline failure"), { code: "network_unavailable" });
      return { ok: true, async json() { return url.includes("/blocks/")
        ? { object: "list", results: [{ id: `text-${id}`, type: "paragraph", paragraph: { rich_text: [{ type: "text", text: { content: "Synthetic QA content" } }] }, has_children: false }], has_more: false, next_cursor: null }
        : { object: "page", id, last_edited_time: "2026-11-01T00:00:00.000Z", archived: false, in_trash: false,
          properties: { title: { type: "title", title: [{ type: "text", text: { content: id } }] } } }; } };
    } });
  let runtime = makeRuntime();
  function makeCoordinator(targetRuntime = runtime) {
    const observed = { ...targetRuntime, async runProject(input) {
      assert.equal(++active, 1, "application-wide exclusive sync execution"); maxActive = Math.max(maxActive, active);
      const source = scheduler.active.get(input.projectKey)?.source;
      events.push({ event: "start", project: input.projectKey, mode: input.mode, source, at: now }); calls.push({ project: input.projectKey, mode: input.mode, source });
      try {
        const hold = holds.get(input.projectKey); if (hold) { hold.entered.resolve(); await hold.release.promise; }
        now += duration;
        const result = await targetRuntime.runProject(input);
        events.push({ event: "complete", project: input.projectKey, mode: result.mode, outcome: result.outcome, summary: result.summary, at: now });
        return result;
      } finally { active--; }
    } };
    return createDesktopSyncCoordinator({ stateDirectory: path.join(directory, "state"), repository, runtime: observed,
      schedulerOptions: { clock: () => now, timer: { setInterval(callback, delay) { const id = timers.size + 1; timers.set(id, { callback, delay }); return id; }, clearInterval(id) { timers.delete(id); } } } });
  }
  const c = makeCoordinator();
  t.after(async () => { for (const hold of holds.values()) hold.release.resolve(); await c.shutdown(); await fs.rm(directory, { recursive: true, force: true }); });
  for (const p of projects) await fs.mkdir(path.join(directory, p.relativeMirrorFolder));
  await c.initialize(); duration = 0;
  for (const p of projects) {
    const seeded = await c.runProject({ projectKey: p.rootPageId, mode: "full" });
    assert.equal(seeded.outcome, "success", JSON.stringify(seeded));
    states.push(await runtime.getCommittedState(p.rootPageId));
  }
  duration = 2000; events.length = 0; calls.length = 0; network.length = 0;
  const h = { c, runtime, storage, projects, settings, calls, events, network, timers,
    get scheduler() { return scheduler; }, get now() { return now; }, get maxActive() { return maxActive; },
    setTime(value) { assert.ok(value >= now, "controlled clock must be monotonic"); now = value; },
    setDuration(value) { duration = value; }, setOnFetch(value) { onFetch = value; }, fail, holds,
    hold(id) { const hold = { entered: deferred(), release: deferred() }; holds.set(id, hold); return hold; },
    async coverage(index, { incremental = T, hierarchy = T, full = T } = {}) {
      const p = projects[index];
      await storage.saveProjectState({ storageRoot: path.join(directory, p.relativeMirrorFolder), project: { ...states[index],
        lastSuccessfulSyncAt: iso(incremental), lastHierarchyDiscovery: { complete: true, completedAt: iso(hierarchy) }, lastFullReconciliationAt: iso(full) } });
    },
    async read(id = "p0") { return runtime.getSchedulingState(id); },
    async sample(label) { const snapshot = await c.getScheduleSnapshot(); const value = { at: now, snapshot: JSON.parse(JSON.stringify(snapshot)) }; (observations[name] ??= { events, samples: {} }).samples[label] = value; return snapshot; },
    resetMetrics() { helperCalls = 0; pageInspections = 0; }, metrics() { return { helperCalls, pageInspections }; },
    async restart() { const nextRuntime = makeRuntime(), next = makeCoordinator(nextRuntime); await next.initialize(); t.after(() => next.shutdown()); return next; },
    async tick() { assert.equal(timers.size, 1); const timer = [...timers.values()][0]; assert.equal(timer.delay, I.evaluationMs); await timer.callback(); },
  };
  observations[name] = { events, samples: {} };
  return h;
}
module.exports = { fixture, T, I, iso, observations };
