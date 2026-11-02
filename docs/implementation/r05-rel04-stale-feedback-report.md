# REL-04 — Stale Synchronization Feedback Reconciliation

Implemented in `/tmp/docnest-r05-integration` on `integration/r05-sync-ui`, HEAD `9101643c54e1569540d2fa45003f8e13475d100b`. The prior owner release remained applicable. Branch, status, applicable guidance, and existing REL-02/REL-03/UI-NOTIFY-02 changes were inspected. All 374 inventoried existing files remained stable before production edits. No concurrent source changes were observed.

No commits, pushes, merges, rebases, branch switches, discarded changes, or edits to another worktree. Synthetic tests and temporary backend state were used; no live Notion connection or production application data was accessed.

## Reproduction and root cause

Q-01 remained reproducible after UI-NOTIFY-02. The initial 11-case reproduction suite had **seven failures and four passing preservation cases**:

- Dashboard, Project Details, and Detailed Progress each retained a transient error after a successful synchronization and a failed post-command read, even when subsequent authoritative reads succeeded.
- Each screen also retained the action error after a later successful automatic run.
- An older long-running action's late failure could overwrite a newer Copy Path error.
- Project isolation, unrelated-success preservation, retention when only old historical success was available, and maintenance attention already worked and remained guarded by tests.

UI-NOTIFY-02 associated feedback with an action key and protected it from unrelated successful completions. It had no authoritative-run recovery evidence, no attempt ordering for competing failures, and controller-local state was lost on navigation. Renderer mapping also omitted the already-available run start timestamp.

Review added two stricter negative cases before the final correction: a successful run observed before an unacknowledged request fails is insufficient evidence for that failure, and an operational rejection must not disappear merely because an automatic run succeeds. Both initially failed, then passed after acknowledgement and failure-time checks were added.

## Reconciliation behavior

The existing interaction hook retains its single owned feedback slot and pending guards. Each attempted action now has a local ordering number. An older action cannot replace a newer error, and unrelated successful actions still cannot clear that error.

Sync/retry feedback captures project identity, the previously visible run identity, invocation time, and the requested/retried mode where known. Existing command replies can optionally forward only the project ID and successful run's start/completion timestamps to the invoking controller. This observer is presentation evidence from the existing reply; it performs no reads and cannot interrupt synchronization if it fails.

Feedback clears only with sufficient authoritative evidence:

1. The matching project is idle and its latest result is successful, with zero failed pages and no issue or current maintenance evidence.
2. Current storage/connection unavailability cannot qualify as recovery.
3. The successful record differs from the previously visible record, has valid ordered timing, and is newer than the action's original historical record.
4. A failed post-command read can be reconciled with the exact successful run acknowledged by that command. This also handles a manual request joining an existing writer.
5. Without that acknowledgement, an automatic run must start strictly after the failure was observed. A run already successful while an unacknowledged request was pending cannot clear the later error.
6. Explicit Full Sync/retry mode requirements cannot be satisfied by a weaker run.
7. A structured REL-03 operational rejection retains its recovery instructions until the owning manual retry has matching acknowledged success. An unrelated automatic run is insufficient.
8. Sync All requires sufficient evidence for every project originally targeted.

A resolved retry promise with unchanged/unsuccessful run state does not by itself dismiss an earlier unresolved error. Snapshot refresh, navigation, another project's success, and a historical success are never recovery evidence on their own.

## Ownership and navigation

The application retains the existing Dashboard, Project Details, and Detailed Progress interaction hooks in its React component state. Controllers still support local use when mounted independently. No module-level notification store, error queue, persistent feedback storage, extra polling system, or synchronization authority was added.

Project-specific controller keys include project identity. A retained error from project A is not displayed as project B's error and is not reconciled by B's state. Returning to A preserves the unresolved error until fresh authoritative A evidence qualifies. Existing pending guards remain active across navigation. Feedback ownership, attempt ordering, and recovery are independent of notification styling.

## Files changed relative to the pre-task worktree

Existing production files:

- `code/apps/desktop/renderer/src/services/useInteraction.ts`
- `code/apps/desktop/renderer/src/services/FrontendService.ts`
- `code/apps/desktop/renderer/src/app/DocNestApp.tsx`
- `code/apps/desktop/renderer/src/features/dashboard/DashboardController.tsx`
- `code/apps/desktop/renderer/src/features/dashboard/dashboard.live.ts`
- `code/apps/desktop/renderer/src/features/project-details/ProjectDetailsController.tsx`
- `code/apps/desktop/renderer/src/features/project-details/project-details.live.ts`
- `code/apps/desktop/renderer/src/features/detailed-progress/DetailedProgressController.tsx`
- `code/apps/desktop/renderer/src/features/detailed-progress/detailed-progress.live.ts`
- `code/apps/desktop/renderer/src/features/detailed-progress/detailed-progress.types.ts`
- `code/apps/desktop/renderer/src/features/projects/project-sync.live.ts`
- `code/apps/desktop/renderer/src/features/projects/project-sync.types.ts`

New files:

- `code/apps/desktop/renderer/src/services/sync-feedback.ts`: bounded recovery evidence and validation.
- `code/apps/desktop/renderer/src/services/sync-feedback.test.ts`: timing, identity, mode, maintenance, multi-project, and acknowledgement guards.
- `code/apps/desktop/renderer/src/app/rel04-feedback.test.tsx`: live-adapter/controller and actual application navigation regressions.
- This report.

The optional completion observer extends only the renderer-owned FrontendService boundary. Existing one-argument callers and services remain compatible. No Electron/preload/shared IPC contract changed. The start timestamp and project identity already exist in desktop snapshots; they are now retained in the renderer's presentation data.

## Regression coverage and validation

All requested areas are covered with synthetic fixtures:

- Failed command/read followed by authoritative success on all three sync surfaces.
- Failed manual request followed by a successful manual retry or a later automatic synchronization.
- Project A error versus project B success, including navigation between project details.
- Concurrent Copy Path and synchronization outcomes; older failures and completions cannot overwrite newer errors.
- Duplicate request guards, accessible announcement-only pending feedback, and unchanged routine success suppression.
- Old/unchanged successful history, failed/partial/canceled results, invalid/missing/future timestamps, equal-millisecond ambiguity, and weaker modes remain insufficient proof.
- Current maintenance and inconsistent successful summaries cannot qualify as complete recovery.
- Navigation/remount preserves unresolved errors; a fresh qualifying result on return resolves them.
- Existing historical diagnostics remain unchanged. A normal logical run failure remains in SyncIssues until the canonical latest result changes.
- REL-03 rejection instructions remain visible until an acknowledged successful manual retry.
- A command joining an existing writer can use that writer's actual successful reply to recover from a following read failure.

Final results:

- **493 renderer tests passed across all 42 files**, including **40 new REL-04 cases**. Existing tests were not weakened or edited.
- **170 backend/integration tests passed across nine files**: coordinator, sync IPC, shutdown, R05 status/integration, REL-02, REL-03, scheduler, and real runtime storage policy. These include durable cleanup, historical preservation, and native storage safety regressions.
- Standalone TypeScript checking passed; the final production build passed TypeScript and Vite validation.
- Tracked diff and new-file whitespace checks passed.

The final inventory confirms **362 of 374 pre-existing files remain byte-identical**, with only the 12 listed production files changed and four intended new files added. No existing file was removed. Branch and HEAD are unchanged.

## Preservation and limits

- Backend synchronization, intervals, modes, concurrency, API retry/backoff, classification, persistence, and durable cleanup are untouched.
- REL-02/REL-03 backend and shared contracts, recovery messages, SyncIssues, ActionFeedback, styling, and existing regression files remain byte-identical to the baseline.
- UI-NOTIFY-02's routine pending/success policy and accessible announcements remain intact. No success or pending banner was added.
- No historical record is rewritten, fabricated, or deleted by reconciliation. The existing latest-run history model is unchanged.
- Missing/ambiguous timestamps, clock changes, weaker coverage, or incomplete maintenance cause conservative retention. There is no timeout that dismisses uncertain feedback.
- Feedback remains session-local and single-slot per existing surface; no error queue or persistent transient-error archive was introduced.
- Historical SyncIssues shown beside an active run may still benefit from an explicit “latest completed synchronization” label. That presentation follow-up is documented rather than implemented here.
- Manual macOS/VoiceOver review remains useful; automated tests verify React/Electron-boundary behavior without using production state.

REL-04 implementation, validation, and reporting stop here. No commit or push was performed.
