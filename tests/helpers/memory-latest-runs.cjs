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
