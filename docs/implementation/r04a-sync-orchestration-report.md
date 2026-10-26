# R04A — Sync orchestration implementation report

Date: 26 October 2026.
Status: Implemented; deterministic validation passed. Native application and real-account acceptance remain pending. R04B/R05 were not implemented.

## Authority and isolation

Sources read: [R01 requirements](https://app.notion.com/p/403fce2976e8813e9441eef2ab2ce2e2), [R02 architecture](https://app.notion.com/p/403fce2976e881e4ab5fd5a6d4883b40), and [R04A unit specification](https://app.notion.com/p/405fce2976e881c48f60fdc844f3080b).

Read root and integration AGENTS.md instructions. Used the owner's one-time branch exception. Cloned the remote R03 branch into `/tmp/docnest-r04a` with independent Git metadata; verified its exact tip before creating `refactor/r04a-sync-orchestration`. Existing worktrees and their uncommitted changes were left untouched. No merge, rebase, force-push, installation, release, packaging change, widget change, migration or AGENTS.md change occurred.

## Implementation summary

Added `coordinator.requestSync(projectKey)`, an application-level facade for R05 to adopt later. It reserves the existing project writer before asynchronous committed-state inspection, chooses an internal mode, and executes the existing runtime. Existing manual mode-specific IPC, retry and frontend behavior remain available.

The scheduler adapter now waits for scheduled reconciliation to actually run when it initially joined a weaker manual writer. A canceled joined run does not immediately start another writer; committed due state remains available for the existing failure-retry cadence. Compatible overlaps share the same coordinator run and cleanup.

Unsuccessful cleanup contributes to the existing persisted `summary.failed` count and yields `partial_success`. Cancellation during policy inspection or cleanup remains `canceled`; barriers wait for policy inspection as part of the existing active run. Latest outcomes use the existing repository and are verified after coordinator reconstruction.

## Existing code reused

- SyncScheduler: existing queue, priorities, concurrency limit, automatic pause, evaluation timer, retry cooldown and cadence configuration.
- Sync Coordinator: active writer map, progress, cancellation controllers, storage/removal/shutdown barriers and latest-run persistence.
- Sync runtime: connection/storage eligibility, protected storage preparation and first-run bootstrap for legacy commands.
- SyncEngine: metadata checks, hierarchy discovery, content retrieval, conversion, asset retrieval, path/link handling, manifest reconciliation and complete-only removal candidates.
- Notion Reader/shared request queue: existing rate limits, Retry-After, retries and cooldown behavior.
- Storage/native safety: existing exclusive locks, ownership/evidence verification, atomic operations, safe removals and conflict protection.

## Code removed or simplified

No engine, scheduler, conflict-resolution, frontend or IPC code was removed. The new facade centralizes routine mode selection in a small pure helper. The scheduler adapter no longer treats a weaker joined result as satisfying a stronger scheduled operation. The coordinator remains the desktop removal executor: it consumes candidates and returns an empty candidate list to the scheduler, preventing a second cleanup pass. Generic scheduler removal behavior remains unchanged.

## Files changed

| File | Purpose |
| --- | --- |
| `code/packages/sync-core/src/sync-policy.cjs` | Pure routine mode policy using existing scheduler intervals. |
| `code/apps/desktop/main/src/sync-coordinator.cjs` | Routine facade, protected policy inspection, stronger scheduled follow-up, cleanup failure counts and cancellation classification. |
| `tests/engine/sync-policy.test.cjs` | State, clock and cadence boundary table. |
| `tests/engine/sync-reconciliation-engine.test.cjs` | Real engine/native storage exercised through the routine facade. |
| `tests/integration/desktop-sync-coordinator.test.cjs` | Deduplication, overlap, cancellation/recovery, barriers and durable outcome tests. |
| `docs/implementation/r04a-sync-orchestration-report.md` | Implementation evidence and acceptance requirements. |

## Internal synchronization policy

The helper reads committed project state, not the last root revision or latest outcome alone:

1. Full for missing/empty authoritative hierarchy, no complete discovery marker, or missing/invalid/due full reconciliation timestamp.
2. Refresh Hierarchy when complete discovery is due or its timestamp is missing/invalid.
3. Incremental otherwise, checking all known pages independently.

Clock rollback conservatively makes future markers due; an invalid current clock is rejected. Failed/partial attempts cannot fabricate committed coverage or advance these markers. Existing scheduler defaults remain 5 minutes incremental, 15 minutes hierarchy, 24 hours full, 1 minute evaluation and 5 minutes failure retry. The policy uses the scheduler instance's validated configured intervals.

Automatic work continues through the existing scheduler with its historical independent cadences. Manual routine Sync retains the existing ability to run while automatic work is paused. Runtime eligibility and filesystem safety checks remain authoritative. A routine request joining an active writer returns that writer's actual mode/outcome; stronger due work remains due in committed state. A scheduled stronger request waits for the weaker writer and then executes through the same project lock.

Refresh Hierarchy processes changed and new pages through the existing engine. Full also reuses trustworthy unchanged content; it does not force redundant content retrieval. Only successful complete authoritative Full evidence can produce removal candidates, and storage revalidates their generation, ownership and committed evidence.

## Tests and commands

| Command/check | Result |
| --- | --- |
| `node --test tests/engine/*.test.cjs tests/integration/*.test.cjs` | Final run: 721 passed, 0 failed, 0 canceled, 0 skipped. |
| `node --test tests/engine/sync-policy.test.cjs tests/integration/desktop-sync-coordinator.test.cjs` | 57 passed, 0 failed. |
| `npm --prefix code/apps/desktop/renderer run test:run` | 244 tests passed across 30 files. |
| `npm --prefix code/apps/desktop run build` | Passed; includes renderer `tsc --noEmit` and Vite production build (112 modules). |
| `node --check` on changed CJS source/tests; `git diff --check` | Passed. |
| Scoped source/security checks | Passed; see below. |

Existing renderer dependencies were copied into the isolated clone; renderer lockfile SHA-256 matches the original workspace (`3138f1d38d2cb92531288b60efae2d7f39fb0ed3fa38f6b0e445ba1d765176ea`). No dependencies were installed or updated. Build outputs and dependencies are ignored and excluded from commits.

### Deterministic request-count fixture

The new real-engine test uses the production native filesystem helper and synthetic remote pages:

| Phase | Metadata calls | Full content reads | Discovery calls | Removal executions |
| --- | --- | --- | --- | --- |
| First Sync, root + child | 2 | 2 | 1 | 0 |
| Ordinary unchanged Sync | 2 | 0 | 0 | 0 |
| Changed child | 2 | 1 | 0 | 0 |
| Hierarchy due, new child | 3 | 1 | 1 | 0 |
| Full due, confirmed removed child | 2 | 0 | 1 | 1 |
| Next ordinary Sync | 2 | 0 | 0 | 0 |

These are engine reader/discovery operation counts, not HTTP latency or total discovery-internal API requests.

## Regression coverage

| Required scenario | Evidence |
| --- | --- |
| First synchronization | Policy table, deduplicated first facade call and real-engine first Full. |
| Normal incremental / unchanged optimization | Real-engine facade fixture and existing independent-page metadata/unchanged tests. |
| Scheduled discovery / full due | Policy boundaries, existing scheduler cadence tests and facade fixture. |
| Changed/new pages | Facade content-read counts and existing hierarchy/path/reference tests. |
| Concurrent manual/automatic | Same Full writer/cleanup, weaker manual then scheduled Full, repeated evaluation and scheduler fairness tests. |
| Cancellation/recovery | Policy-read cancel, cleanup cancel, joined-writer cooldown, existing discovery/commit cancellation tests. |
| Incomplete discovery/inaccessible pages | Existing engine fault-isolation and complete-only removal tests. |
| Removal exactly once | Real native removal fixture, manual/automatic executor test and existing stale-evidence/removal tests. |
| Rate limits/retries/cooldown | Existing reader, request queue, desktop Notion rate-limit and scheduler retry suites. |
| Storage/removal/shutdown barriers | New facade policy-read barriers and existing storage-change/coordinator-shutdown suites. |
| R03 functionality | Full backend suite includes Add Project/registry/metadata-only performance tests; all renderer tests pass. |
| Persistent outcomes | New real LatestRunRepository reconstruction tests for success, partial success, failure, cancellation and cleanup failure; existing restart/recovery suite. |

## Scoped security checks

Reviewed the two production changes and verified the complete changed-file allowlist. Checked changed source/tests for private-key, Notion-secret and GitHub-token patterns and checked syntax. No new logging, direct network operation, credential handling or filesystem mutation was added in production changes. Synthetic test data contains no private documents or credentials.

Verified empty diffs against the base for AGENTS.md/agent instructions, shared contracts, renderer, sync runtime, packaging, storage and platform/native safety code. Existing source-level security and filesystem regression tests passed. Dependency manifests/locks did not change; this audit concerns the R04A change scope, not a new release-wide dependency audit.

## Remaining risks

- Real Notion behavior and native GUI acceptance remain unverified by this task. Deterministic tests do not prove real-account latency or removable-volume behavior.
- Existing engine reconciliation markers are committed before coordinator cleanup. Cleanup failure is reported/persisted as partial success and can be retried through the existing Full retry operation; this unit does not change marker/schema policy or invent a persistent cleanup queue. An automatic retry may wait for the next committed Full cadence when the engine already advanced that marker.
- One writer remains enforced within the existing coordinator and storage locks; no additional cross-process job system was introduced.
- Existing conflict behavior is intentionally retained. Archive/recovery migration, retention policy, UI simplification and release acceptance remain R04B/R05 or later work.
- No unresolved architecture or safety decision was required to implement this bounded unit. No live mirror was migrated or mutated.

## Commit SHAs

- Verified R03 base: `7dd2c2292c57fea9745d561784f613714da90a2f`.
- R03 implementation prerequisite from the unit specification: `f4c69b8ec1914231882cec07b118a96987c09e59`.
- R04A implementation: `7d615d6a62eb9b3fae8e6546052e38efe9954cae`.
- This report is committed separately after implementation; the delivery response identifies the final branch tip.

## Manual verification requirements

On a Mac with an isolated test mirror and read-only Notion integration:

1. Register with Sync Now and Sync Later; verify only Sync Now begins a first Full, with independent project folders and correct Markdown/images/links.
2. Exercise current three-mode UI/IPC controls, retry and paused-background manual operations. The routine facade is backend-only until R05.
3. Edit a child while the parent is unchanged, add descendants, rename/move pages and wait for discovery/full cadence; inspect output and request behavior.
4. Simulate inaccessible children, incomplete discovery, failed image retrieval and failed cleanup. Verify Attention/failure outcomes and preservation of last-good files; retry Full where cleanup remains pending.
5. Cancel during discovery, processing and cleanup; retry and restart. Check persisted terminal outcomes and absence of duplicate removals.
6. Exercise storage changes, project removal, external-volume loss, window close/background operation and explicit Quit while work is active. Confirm barriers and previous files remain protected.
7. Confirm existing local conflicts and unmanaged/symlink collisions remain protected. No R04B preservation/migration or archive policy acceptance is implied.
