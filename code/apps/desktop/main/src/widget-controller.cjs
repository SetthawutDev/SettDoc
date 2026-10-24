"use strict";
const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const { aggregateWidgetStatus } = require("./widget-status.cjs");
const { readWidgetProject } = require("./widget-project-reader.cjs");
const { subscribeStateChanges } = require("../../../../packages/storage/src/state-observer.cjs");

function createWidgetController({ repository, coordinator, publisher, readProject = readWidgetProject, clock = () => new Date().toISOString() }) {
  let revision = 0, dirty = false, running, closed = false, unsubscribe;
  let lastPublished, lastReloadAt = 0;
  async function collect() {
    let settings;
    try { settings = await repository.load(); }
    catch { return aggregateWidgetStatus({ now: clock(), applicationState: closed ? "closed" : "running" }); }
    let operationalError = settings.connection.status !== "connected" || coordinator.isStorageChanging()
      || !closed && !coordinator.isRunning();
    if (settings.projects.length) {
      try { if (!settings.mainFolder || !(await fs.stat(settings.mainFolder)).isDirectory()) throw Error();
        await fs.access(settings.mainFolder, constants.W_OK); } catch { operationalError = true; }
    }
    const projects = await Promise.all(settings.projects.map(async project => {
      const state = coordinator.getProjectState(project.rootPageId);
      if (state.activity !== "idle") return { ...state, known: false };
      try {
        const metadata = await readProject(settings, project);
        return { ...state, ...metadata, operationalError: metadata.hasCommittedState === false && Boolean(state.latestResult) };
      }
      catch { return { ...state, known: false }; }
    }));
    return aggregateWidgetStatus({ settings, projects, operationalError, now: clock(), applicationState: closed ? "closed" : "running" });
  }
  async function drain() {
    while (dirty) {
      dirty = false;
      const version = revision;
      const snapshot = await collect();
      if (version !== revision) { dirty = true; continue; }
      // Equal semantic state does not spend another WidgetKit reload. Renew only
      // on an existing state event once the five-minute freshness lease expires.
      const semantic = JSON.stringify({ ...snapshot, generatedAt: null, validUntil: null });
      if (semantic !== lastPublished || Date.parse(snapshot.generatedAt) - lastReloadAt >= 300_000) {
        await publisher.publish(snapshot);
        lastPublished = semantic; lastReloadAt = Date.parse(snapshot.generatedAt);
      }
    }
  }
  function refresh() {
    revision++; dirty = true;
    if (!running) running = drain().catch(() => { /* Widget failure never fails sync. */ }).finally(() => {
      running = null;
      if (dirty) void refresh();
    });
    return running;
  }
  return {
    start() { if (!unsubscribe) unsubscribe = subscribeStateChanges(() => { void refresh(); }); return refresh(); },
    refresh,
    async close() {
      unsubscribe?.(); unsubscribe = null; closed = true;
      await refresh();
      while (running) await running;
    },
  };
}
module.exports = { createWidgetController };
