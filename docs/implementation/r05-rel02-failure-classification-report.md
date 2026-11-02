# REL-02 — Failure Classification Correctness

Implemented on `integration/r05-sync-ui` in `/tmp/docnest-r05-integration`, based on HEAD `9101643c54e1569540d2fa45003f8e13475d100b` and the existing uncommitted SYNC-UI work. The owner confirmed Codex 1 had released the worktree before implementation. No commits, pushes, branch changes, merges, or rebases were performed.

## Reproduction before production changes

An isolated Node test suite reproduced Cases A–C before the production fix. The initial 12 regression cases failed. Tests use synthetic repositories/runtimes and temporary state directories; subsequent runtime tests also exercise the real storage/native boundary. No live Notion service, Keychain credentials, or production application state was used.

| Case | Reproduced defect and root cause | Corrected behavior |
| --- | --- | --- |
| A: successful pages, pending/failed cleanup | Coordinator added cleanup counts/exceptions to `summary.failed`. | Failed-page count stays zero. Current maintenance is pending or unavailable. The actual completed run remains `partial_success` when maintenance is incomplete. |
| B: startup cleanup inspection error | Catch-all substituted one pending item, then rewrote prior outcome, issue evidence, and counts; absent history received fabricated timestamps. | Startup retains the exact completed result and durable history bytes. Current inspection failure is separate. Absent history remains absent. |
| C: credentials/storage fail before page work | Coordinator and engine synthesized one failed page for project-level failures; coordinator dropped the exception cause. | Zero failed pages, failed run outcome, and allowlisted run-level cause evidence survive IPC and restart. |

Deferred publication was also classified correctly: pages blocked by cleanup or a follow-up preflight failure are pending rather than fabricated failed pages. A genuinely failed page returned by the follow-up remains a page failure. Runtime calls, modes, cleanup order, and follow-up admission conditions are unchanged.

## Implementation and contract

- Engine run/storage-state errors no longer increment a page counter when no page result exists.
- Coordinator records current maintenance separately from latest completed-run history. Existing startup and completion checks populate it; no new filesystem checks, polling, or synchronization work were added.
- Startup never publishes a replacement completed result merely because cleanup inspection found pending work or failed.
- Cleanup attention, page failures, and run-level causes remain independent. Existing durable cleanup records, archive authority, and recovery gates are untouched.
- Successful recovery through the existing run/cleanup path clears the current maintenance observation. Project removal/re-registration clears the associated observation alongside existing latest-run cleanup.
- Dashboard, project details, and detailed progress carry and display current maintenance separately. Historical outcomes/counts stay intact. A failed run retains its Failed status alongside maintenance attention. Manual sync controls, pause/resume controls, and countdown behavior are unchanged.

The shared result changes are additive:

- `DocNestDesktopSyncSnapshot.maintenance` is optional/null, with status `pending` or `unavailable`, optional observed cleanup/missing-page counts, and safe issue evidence. It has no completion timestamp and is not persisted as a completed run.
- Issue evidence optionally carries `scope` (`run` or `maintenance`) and an allowlisted `code`. Existing page issues and legacy records without these fields remain valid. Hierarchy/run/storage-state evidence is identified as run-level evidence instead of using failed-page counts as a proxy.
- Existing issue kinds, sync commands, execution modes, and page-count fields remain unchanged. Unknown codes are removed or reduced to `operation_failed`; raw messages, stacks, credentials, source bodies, and absolute paths remain excluded.

## Persistence compatibility

`LatestRunRepository`, schema version 1, and atomic-write implementation are unchanged. Its existing validation uses the extended safe-issue sanitizer. Older records with no issue list or only the original issue fields remain readable. Unrelated legacy records remain unchanged when another project's result is written.

Startup inspection preserves stored outcome, timestamps, counts, and evidence, including byte-for-byte checks. A failed atomic replacement retains the previous durable record while the actual in-memory terminal outcome remains available. Durable pending cleanup reconstructs current attention after restart even when the latest-result write failed.

No historical count repair is attempted: older records may contain maintenance-inflated counters whose original provenance has already been discarded. Those records are preserved until replaced by a real completed run.

Compatibility direction is old data read by the updated application. A pre-REL-02 build's strict issue validator does not understand new scope/code fields; downgrade compatibility for newly written extended records is not provided by this change.

## Files changed relative to the pre-task worktree

Production:

- `code/apps/desktop/main/src/sync-coordinator.cjs`
- `code/apps/desktop/main/src/sync-ipc.cjs`
- `code/packages/sync-core/src/sync-engine.cjs`
- `code/packages/shared-contracts/src/sync-issues.cjs`
- `code/apps/desktop/renderer/src/desktop.d.ts`
- `code/apps/desktop/renderer/src/components/SyncIssues.tsx`
- `code/apps/desktop/renderer/src/features/projects/ProjectSyncStatus.tsx`
- `code/apps/desktop/renderer/src/features/projects/project-sync.live.ts`
- `code/apps/desktop/renderer/src/features/projects/project-sync.types.ts`
- `code/apps/desktop/renderer/src/features/dashboard/ProjectCard.tsx`
- `code/apps/desktop/renderer/src/features/dashboard/dashboard.live.ts`
- `code/apps/desktop/renderer/src/features/dashboard/dashboard.types.ts`
- `code/apps/desktop/renderer/src/features/project-details/ProjectDetails.tsx`
- `code/apps/desktop/renderer/src/features/project-details/project-details.live.ts`
- `code/apps/desktop/renderer/src/features/project-details/project-details.types.ts`
- `code/apps/desktop/renderer/src/features/detailed-progress/DetailedProgress.tsx`
- `code/apps/desktop/renderer/src/features/detailed-progress/detailed-progress.live.ts`
- `code/apps/desktop/renderer/src/features/detailed-progress/detailed-progress.types.ts`

Tests:

- `tests/integration/rel02-failure-classification.test.cjs` (new)
- `tests/integration/desktop-sync-coordinator.test.cjs`
- `tests/integration/desktop-runtime-storage-policy.test.cjs`
- `code/apps/desktop/renderer/src/components/rel02-classification.test.tsx` (new)
- `code/apps/desktop/renderer/src/features/projects/r05-live.test.ts`

Documentation: this report.

Existing tests were retained. Cleanup-only failed-page assertions were corrected to zero, and startup assertions now check separate current maintenance while preserving the historical outcome or absence of history. Coordinator snapshot assertions include the additive maintenance field.

## Validation

Final validation has no failing tests:

- **163 backend tests passed** across classification, coordinator, sync IPC, R05 status, schedule projection/IPC, R05 integration, shutdown, scheduler, sync policy, and page progress suites.
- **127 storage/engine/restart tests passed** across `desktop-runtime-storage-policy`, `restart-recovery`, `sync-reconciliation-engine`, and `runtime-storage-integration`.
- **403 renderer tests passed** across all 37 test files, including current maintenance with historical success or absent history on all three surfaces, failed-run precedence, and maintenance recovery through live adapters.
- TypeScript validation passed, both standalone and within the production build.
- Production Vite build passed.
- Diff whitespace validation passed.

Regression coverage includes all eight requested scenarios: pending cleanup, thrown cleanup failure, page failure plus maintenance, startup inspection exception, historical preservation, pre-page project failure, maintenance recovery, and atomic persistence failure. Additional cases cover safe evidence sanitization, legacy records, deferred publication, and real runtime credential/storage preflight without any Notion request.

The initial red reproduction cases and interim assertions expecting the old snapshot/count behavior were corrected without removing tests. Final focused runs supersede those failures.

A pre-task SHA-256 inventory and source copies were kept outside the repository at `/private/tmp/docnest-rel02-baseline`. Of 364 recorded existing files, only the 21 listed existing files changed; the other 343 files remained byte-identical, including unrelated SYNC-UI artifacts. The two new test files and this report are the only new REL-02 files.

## Remaining limits and handoff

- Previously stored inaccurate counters are retained; reliable historical reconstruction is unavailable.
- Issue details remain capped at five and the existing `issueCount` aggregation is unchanged; an exact total across large combinations of page/run/maintenance issues is not guaranteed by REL-02.
- Current maintenance refreshes at existing startup/completion checks. No additional background inspection or scheduling behavior was introduced.
- Native visual/VoiceOver QA was not performed. Automated storage tests used temporary native helpers and synthetic fixtures.
- Broader Q-01 feedback lifecycle and Q-03 recovery-message work remain outside REL-02.
- Optional issue metadata requires the updated reader; consider the downgrade limitation before rolling back binaries.

REL-03 can proceed from this validated implementation. No unresolved REL-02 test failure blocks that work. This task stops here without beginning REL-03 or committing changes.
