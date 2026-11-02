# DocNest R05 — SYNC-UI-01/02/03 integration report

Date: 2026-10-29. Assessment: **PASS WITH WARNINGS**.

## A. Integration Summary

| Item | Verified value |
| --- | --- |
| Source 1 | `/tmp/docnest-r05`, `refactor/r05-ui-simplification` |
| Source 2 | `/tmp/docnest-r05-sync03`, `feat/r05-sync-ui-03` |
| Both source HEADs / common baseline | `9101643c54e1569540d2fa45003f8e13475d100b` |
| Source 1 changes | 59 tracked modified files, 31 untracked files; nothing staged |
| Source 2 changes | 5 tracked modified files, 8 untracked files; nothing staged |
| Integration worktree | `/tmp/docnest-r05-integration` (`/private/tmp/docnest-r05-integration`) |
| Integration branch | `integration/r05-sync-ui` |
| Backing repository | `/tmp/docnest-r05-integration.git`, independently cloned locally before creating the linked worktree |

The target directory did not exist. The two sources have identical committed baselines but substantially different working states. The original owner worktree on `main` is older and has unrelated dirty changes; it was not used as the integration baseline and was not edited. No commit, push, merge, rebase, reset or source-worktree edit was performed.

Read the Source 1 `r05_sync_ui` report near line 249. Its changed-path list overlaps pre-existing changes and was not treated as authorization to transfer whole files. Source 2's tracked and untracked implementation and tests were inspected before transfer. Pre-integration source patches and SHA-256 manifests are retained in `/tmp/docnest-r05-audit`.

The [complete inventory](r05-sync-ui-integration-inventory.md) lists all 103 changed-source entries and their disposition. Shared changed files were `Dashboard.tsx` and `sync-coordinator.cjs`; neither was resolved by overwriting one implementation with the other. The Dashboard combines countdown insertion with manual eligibility. The coordinator takes the schedule getter, excludes unrelated profiling, and receives the confirmed mode-selection fix.

Transferred functionality includes the accessible manual split button, explicit command routing, actual active/completed mode presentation, paused manual eligibility, countdown projection/getter/preload/types/hook/component, and independent source tests. Required untracked files were transferred. Existing Dashboard/card/progress layouts remain the baseline layouts because their source rewrites were unrelated pre-existing work. Mode/status/eligibility changes were extracted into those layouts. Loading surfaces, ribbons, notifications, copy-feedback redesign, unrelated controller/style changes, profiling, metadata reuse and filesystem optimizations were excluded.

Before/after source checks confirm matching branch, HEAD, porcelain Git status, and hashes of every modified/untracked source file. Dependencies were copied into the integration directory; source dependency directories were not used as writable caches.

The final changed-file list appears at the end of this report. All changes remain uncommitted.

## B. Architecture Validation

```text
Committed project coverage + pause state + scheduler queues/retry limits
    → SyncScheduler (existing scheduling authority)
    → Coordinator.getScheduleSnapshot (read-only eligibility projection)
    → dashboard IPC: docnest:sync-schedule:get
    → preload: docnest.syncSchedule.getSnapshot()
    → useSyncSchedule
    → Dashboard navbar countdown and schedule popover
```

`readSyncSchedule` observes the existing scheduler/provider state. It never evaluates, enqueues, dispatches, or requests synchronization. It uses committed `lastSuccessfulSyncAt`, `lastHierarchyDiscovery.completedAt`, and `lastFullReconciliationAt`, plus existing retry restrictions. Latest-run display history is not the schedule clock. Missing committed coverage makes Full due; unreadable state is unavailable. Full coverage suppresses smaller automatic jobs according to existing scheduler rules. The projection considers project/global pause, active coordinator reservations, scheduler-active work, pending jobs, Full coverage, per-mode retry restrictions, quiescence and multiple projects. Project removal/storage barriers remain in the existing coordinator/runtime paths.

Intervals verified directly in `sync-scheduler.cjs`: Incremental **5 minutes**, Refresh Hierarchy **15 minutes**, Full **24 hours**, evaluation **1 minute**, automatic failure retry **5 minutes**. No interval, rate limit, burst policy or concurrency configuration was changed.

Manual main-button Sync and Auto use the existing `requestSync`. Explicit choices use existing `runProject` with `incremental`, `refresh_hierarchy` or `full`. Retry uses the previous actual mode through `retryProject`; Cancel uses `cancelProject`; Sync All continues to send automatic-selection requests. Global automatic pause permits eligible manual work. Project pause, connection/storage restrictions, pending actions and active work retain their UI/service guards. Existing exact-key IPC command validation and runtime project/storage/connection checks remain in place; no authorization was moved into the renderer.

The coordinator reserves each project's existing writer before asynchronous policy reads. Duplicate requests join that reservation. Automatic work retains the scheduler's default one-project dispatch limit, and existing manual operations retain their established coordinator path. There is no new global concurrency rule or second writer. Tests cover joining, stronger scheduled reconciliation after weaker manual work, queued project deletion and competing operations. Existing storage locking, recovery and removal authority are unchanged.

Status and mode remain separate: activity is idle/queued/syncing/canceling, while mode is Incremental/Refresh Hierarchy/Full. A pending Auto policy read now reports unknown mode rather than an unselected Incremental mode. Renderer optimistic starts likewise clear active mode. Runtime effective-mode notifications update coordinator state and navbar/card/details/progress presentation; completed history uses the actual returned mode. Queued scheduling work does not become an active project run just because it has a deadline. The navbar may display an active mode while its popover also shows queued work for another project. Due and Queued are eligibility/queue states, not guaranteed start times; the popover explicitly explains variable start time.

The one new IPC channel is parameterless and read only. The handler checks connection, writable configured storage and coordinator availability; no input controls project identity or execution. The preload exposes only the getter. The renderer's schedule mode names agree with the existing desktop sync contract. Missing bridge data, rejected reads and unavailable storage produce unavailable presentation rather than fabricated timestamps.

The schedule hook serializes requests, coalesces a refresh arriving during an in-flight request, refreshes on Dashboard snapshot changes, polls every 5 seconds, and refreshes on focus/visibility restoration. Its timers/listeners are removed on cleanup, and late responses are ignored after unmount/API replacement. Display ticking uses absolute wall time every second and does not issue sync commands. Countdown rerenders do not remount the manual controls or reset an open mode menu. Existing project-status subscriptions continue their established one-second polling lifecycle. These independently refreshed views are eventually consistent, rather than one atomic cross-IPC snapshot.

## C. Test Matrix

Final totals and commands from the completed rerun follow. Counts overlap where focused suites are subsets of broader suites; they must not be added together.

| Test group | Cases / coverage | Passed | Failed | Skipped |
| --- | --- | ---: | ---: | ---: |
| Full renderer regression | 36 files: baseline renderer plus mode/countdown/cross-feature tests | 370 | 0 | 0 |
| Focused backend | Scheduler, coordinator, sync IPC/status, countdown and combined scenarios | 114 | 0 | 0 |
| Broader backend | All engine and integration test files, including native filesystem/restart/packaging regression | 854 | 0 | 0 |
| Cross-feature backend subset | Manual modes, runtime upgrades, policy reservation, queues, retry/cancel, pauses, removal, reconstruction, clock and shutdown | 18 | 0 | 0 |
| Cross-feature renderer subset | Tick/refresh preserves menu focus; API replacement clears stale data; navigation cleans up listeners/late reads | 3 | 0 | 0 |
| Isolated Electron renderer | Light/dark at 1200/760/390 px plus reduced motion and console checks | 7 checks | 0 | 0 |
| TypeScript | `tsc --noEmit`, also repeated by the production build | Passed | 0 | 0 |
| Production build | Vite, 113 transformed modules | Passed | 0 | 0 |
| Diff/source integrity | Tracked/untracked whitespace review; source status/HEAD/hash preservation | Passed | 0 | 0 |

SYNC-UI-01/02 renderer coverage includes `SyncAction.test.tsx`, `sync-mode.test.tsx`, `manual-sync.test.tsx`, live Dashboard/Project Details adapters, shared project-status presentation, Detailed Progress, foundation components and interaction tests. It tests all choices, Auto on the main button after an explicit choice, duplicate guards, global pause/manual behavior, project/connection/storage restrictions, Retry/Cancel/Sync All, active/completed/unknown modes and runtime upgrades. The combined renderer total differs from Source 1's 482 because unrelated source-worktree UI/loading/ribbon additions were deliberately excluded, while baseline tests were retained.

SYNC-UI-03 coverage includes authoritative committed timestamps, exact intervals, earliest eligibility across projects, Full precedence, retry restrictions, missing/unreadable state, active/queued work, all-paused state, zero remaining time staying Due/Queued, read-only IPC/preload exposure, unavailable storage, slow reads, polling, focus/visibility restoration and listener cleanup.

The 18 new backend scenarios are in `tests/integration/r05-sync-ui-integration.test.cjs`. They use controlled clocks, deferred execution and synthetic repositories/runtime data. They test manual Incremental/Hierarchy/Full with a running countdown; actual Full upgrades through active state/history/deadlines; automatic work becoming due behind a manual writer; two simultaneously eligible projects; manual Full on a queued project; automatic failure/partial/cancellation retry delays; failed manual Retry/Cancel; pause/all-paused/overdue resume; deletion while queued; coordinator reconstruction with retained committed coverage/history; forward/backward time changes; and disconnected/shutdown availability. The cross-feature reconstruction uses synthetic in-memory persistence; the broader suites separately exercise real durable latest-run, manifest and native crash-recovery paths.

The three new renderer scenarios additionally verify that schedule ticks/refreshes preserve the same menu DOM and keyboard focus, one explicit choice emits one command, API changes clear old data, outside interaction closes the other popover, navigation removes listeners, and late reads cannot restore old UI. Source tests cover Enter/Space/arrows/Home/End/Tab/Escape, focus restoration and unavailable controls. The Electron fixture imports production renderer components, uses a temporary profile, loads no production preload/main services and never accesses Notion. It checks actual layout bounds, no horizontal overflow, focus restoration and reduced-motion CSS in a hidden native renderer window.

Commands executed from the integration root unless stated otherwise:

```sh
# Initial combined focused baseline: 96 passed
node --test tests/integration/desktop-sync-coordinator.test.cjs tests/integration/desktop-sync-ipc.test.cjs tests/integration/desktop-sync-schedule.test.cjs tests/integration/r05-sync-status.test.cjs tests/engine/sync-scheduler.test.cjs

# Reproducer and focused correction validation
node --test tests/integration/r05-sync-ui-integration.test.cjs
node --test tests/integration/r05-sync-ui-integration.test.cjs tests/integration/desktop-sync-schedule.test.cjs tests/integration/desktop-sync-coordinator.test.cjs

# Final focused backend: 114 passed
node --test tests/integration/r05-sync-ui-integration.test.cjs tests/integration/desktop-sync-schedule.test.cjs tests/integration/desktop-sync-coordinator.test.cjs tests/integration/desktop-sync-ipc.test.cjs tests/integration/r05-sync-status.test.cjs tests/engine/sync-scheduler.test.cjs

# Broader backend, initially and again after corrections/build prerequisite
node --test tests/engine/*.test.cjs tests/integration/*.test.cjs

# In code/apps/desktop/renderer
npm run test:run
npm run test:run -- src/components/sync-ui-integration.test.tsx
npm run typecheck
npm run build

# Isolated native Electron renderer checks
code/apps/desktop/node_modules/.bin/electron tests/appearance/r05-sync-ui.cjs

git diff --check
```

Evidence logs are in `/tmp/docnest-r05-audit`: `backend-initial.log`, `cross-backend-before.log`, `cross-renderer-before.log`, `focused-backend-fixed.log`, `focused-backend-final.log`, `backend-full.log`, `backend-final.log`, `renderer-initial.log`, `renderer-final.log`, `build-final.log`, and `electron-ui-final.log`. The first broad run's 850/852 result includes the reproduced mode defect and an absent-build prerequisite; it is not the final result.

## D. Failure Register

### R05-INT-01 — Auto reservation reports an unselected execution mode

- **Severity:** Medium; incorrect synchronization state/mode, no unsafe dispatch observed.
- **Reproduction:** Defer the first committed-state read, call `requestSync`, inspect project and schedule snapshots before releasing it. An automatic Full may join the same reservation. No runtime execution has started, yet the project reported Incremental.
- **Root cause:** The coordinator seeded its reservation with the routine request's placeholder `incremental`. The schedule projection could also fall back to a scheduler job's requested mode while that job was only joining the writer.
- **Affected components:** Coordinator state, schedule projection, all active-mode renderer surfaces.
- **Fix:** Reserve Auto with `mode: null` and determining progress. Give an existing coordinator reservation precedence over a waiting scheduler job; use reservation presence to block new eligibility even while its mode is unknown. Scheduling policy and writer behavior are unchanged.
- **Regression:** `Auto policy reservation never claims Incremental before mode selection completes`; upgrade/queue/coordinator/IPC regressions.
- **Status:** Fixed; reproduced before correction and focused regressions pass.

### R05-INT-02 — Schedule API replacement retains stale countdown

- **Severity:** Medium; stale schedule presentation.
- **Reproduction:** Resolve API A's deadline, rerender with API B whose first response is deferred. The old A countdown remains visible.
- **Root cause:** The hook invalidated in-flight callbacks but did not clear the previously stored snapshot when its API dependency changed.
- **Affected components:** `useSyncSchedule`, navbar countdown.
- **Fix:** Clear the snapshot when installing a new API lifecycle. Late old responses remain ignored and no new timer/channel/store was added.
- **Regression:** `changing schedule API clears old deadlines before the new source resolves`, plus navigation/unmount/late-read checks.
- **Status:** Fixed; reproducer initially failed and the final renderer suite passes.

### R05-TEST-01 — Legacy conflict test rejects authorized mode selector

- **Severity:** Low; test integration mismatch, not an execution defect.
- **Reproduction:** Run `DocNestApp.conflicts.test.tsx` with the split button. Its negative selector `/Review Conflict|Choose sync mode/` matches the new authorized button.
- **Root cause:** The old test coupled conflict retirement to the absence of every sync-mode choice.
- **Fix:** Continue asserting that Review Conflict and legacy conflict resolution actions are absent; separately require the new mode selector to be enabled. No assertion was skipped or weakened to conceal a behavior failure.
- **Regression:** Same application-level conflict test; full renderer passes.
- **Status:** Resolved.

### R05-VAL-01 — Fresh-worktree packaging test requires renderer build

- **Severity:** Low; validation prerequisite, not a product defect.
- **Reproduction:** Start the broad backend suite before building a fresh worktree. `desktop-packaging.test.cjs` cannot access `renderer/dist/index.html`.
- **Root cause:** Packaging validation consumes generated renderer output; the new worktree intentionally started without generated artifacts.
- **Fix:** Run the required production build before the final broad suite. No production logic or test assertion changed.
- **Regression:** Final `desktop-packaging.test.cjs` within the broader suite.
- **Status:** Resolved; all 854 broader backend tests, including packaging, pass.

## E. Remaining Risks

- Manual native macOS visual review and VoiceOver testing were **not performed**. Automated DOM keyboard/focus and hidden Electron layout checks passed, but they do not establish spoken announcements, native pointer feel or visual polish in the installed application.
- Focus/visibility restoration, wall-clock changes and sleep-like jumps were automated. Actual OS sleep/wake, changing the machine clock, long background suspension and a real packaged-app relaunch were **not performed**. No machine clock or personal app setting was modified.
- No live Notion request or owner data/profile was accessed. Tests establish synthetic execution, IPC routing, storage safety and projection behavior; live service availability and permission changes were not exercised.
- Snapshot reads are independently refreshed. Brief cross-surface differences can occur between polling/command refreshes; the display promises earliest eligibility rather than a guaranteed start. Existing scheduler behavior after restart, including its in-memory retry bookkeeping, was preserved.
- The baseline backend remains unchanged apart from the read-only schedule path and the confirmed mode-presentation correction. Excluded source-worktree optimizations and UI rewrites require their own integration/review.

## F. Final Assessment

**PASS WITH WARNINGS** — the requested features are combined, the reproduced state defects are corrected, and final validation passes: 854 broader backend tests, 370 renderer tests, 114 overlapping focused backend tests, seven automated Electron checks, TypeScript, production build and diff/source integrity checks. There are zero remaining automated failures or skips. Warnings concern explicitly unperformed manual/native lifecycle and live-service checks, not known blocking synchronization failures.

## Final changed files


47 files: 27 modified tracked files and 20 new files, including this report and the inventory. Generated build/dependency artifacts are ignored.

- `code/apps/desktop/main/src/dashboard-ipc.cjs`
- `code/apps/desktop/main/src/sync-coordinator.cjs`
- `code/apps/desktop/main/src/sync-schedule.cjs`
- `code/apps/desktop/preload/src/preload.cjs`
- `code/apps/desktop/renderer/src/app/DocNestApp.conflicts.test.tsx`
- `code/apps/desktop/renderer/src/app/interaction-hardening.test.tsx`
- `code/apps/desktop/renderer/src/components/SyncAction.test.tsx`
- `code/apps/desktop/renderer/src/components/SyncAction.tsx`
- `code/apps/desktop/renderer/src/components/SyncScheduleCountdown.test.tsx`
- `code/apps/desktop/renderer/src/components/SyncScheduleCountdown.tsx`
- `code/apps/desktop/renderer/src/components/sync-action.css`
- `code/apps/desktop/renderer/src/components/sync-schedule-countdown.css`
- `code/apps/desktop/renderer/src/components/sync-ui-integration.test.tsx`
- `code/apps/desktop/renderer/src/desktop.d.ts`
- `code/apps/desktop/renderer/src/features/dashboard/Dashboard.tsx`
- `code/apps/desktop/renderer/src/features/dashboard/ProjectCard.tsx`
- `code/apps/desktop/renderer/src/features/dashboard/dashboard.live.test.ts`
- `code/apps/desktop/renderer/src/features/dashboard/dashboard.live.ts`
- `code/apps/desktop/renderer/src/features/dashboard/dashboard.test.tsx`
- `code/apps/desktop/renderer/src/features/dashboard/dashboard.types.ts`
- `code/apps/desktop/renderer/src/features/dashboard/manual-sync.test.tsx`
- `code/apps/desktop/renderer/src/features/dashboard/manual-sync.ts`
- `code/apps/desktop/renderer/src/features/detailed-progress/DetailedProgress.tsx`
- `code/apps/desktop/renderer/src/features/detailed-progress/detailed-progress.live.ts`
- `code/apps/desktop/renderer/src/features/detailed-progress/detailed-progress.test.tsx`
- `code/apps/desktop/renderer/src/features/detailed-progress/detailed-progress.types.ts`
- `code/apps/desktop/renderer/src/features/project-details/ProjectDetails.tsx`
- `code/apps/desktop/renderer/src/features/project-details/project-details.live.test.ts`
- `code/apps/desktop/renderer/src/features/project-details/project-details.live.ts`
- `code/apps/desktop/renderer/src/features/project-details/project-details.test.tsx`
- `code/apps/desktop/renderer/src/features/project-details/project-details.types.ts`
- `code/apps/desktop/renderer/src/features/projects/ProjectSyncStatus.tsx`
- `code/apps/desktop/renderer/src/features/projects/project-sync-status.test.tsx`
- `code/apps/desktop/renderer/src/features/projects/project-sync.live.ts`
- `code/apps/desktop/renderer/src/features/projects/project-sync.types.ts`
- `code/apps/desktop/renderer/src/features/projects/sync-mode.test.tsx`
- `code/apps/desktop/renderer/src/features/projects/sync-mode.ts`
- `code/apps/desktop/renderer/src/services/sync-schedule.types.ts`
- `code/apps/desktop/renderer/src/services/useSyncSchedule.ts`
- `code/apps/desktop/renderer/src/test/components.test.tsx`
- `code/packages/shared-contracts/src/desktop-sync-schedule.cjs`
- `docs/implementation/r05-sync-ui-integration-inventory.md`
- `docs/implementation/r05-sync-ui-integration-report.md`
- `tests/appearance/r05-sync-ui-fixture.tsx`
- `tests/appearance/r05-sync-ui.cjs`
- `tests/integration/desktop-sync-schedule.test.cjs`
- `tests/integration/r05-sync-ui-integration.test.cjs`
