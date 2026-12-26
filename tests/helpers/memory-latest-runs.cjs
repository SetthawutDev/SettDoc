/*
 * Purpose: Provides controlled memory latest runs fixtures so safety tests do not depend on private projects or credentials.
 * Used by:
 *   - tests/engine/sync-reconciliation-engine.discovery.test.cjs
 *   - tests/integration/desktop-coordinator-shutdown.test.cjs
 *   - tests/integration/desktop-shared-sync-queue.test.cjs
 *   - tests/integration/desktop-sync-coordinator.test.cjs
 *   - tests/integration/desktop-sync-schedule.test.cjs
 *   - tests/integration/r05-sync-ui-integration.test.cjs
 */
"use strict";
// For coordinator-only fixtures with synthetic absolute paths. Durable behavior
// uses the real repository in restart-recovery.test.cjs.
function memoryLatestRuns() {
  let runs = [];
  return {
    load: async () => ({ schemaVersion: 1, runs }),
    async set(projectKey, result) { runs = [...runs.filter((run) => run.projectKey !== projectKey), { projectKey, ...result }]; },
    async remove(projectKey) { runs = runs.filter((run) => run.projectKey !== projectKey); },
    async retain(keys) { runs = runs.filter((run) => keys.has(run.projectKey)); },
  };
}
module.exports = { memoryLatestRuns };
