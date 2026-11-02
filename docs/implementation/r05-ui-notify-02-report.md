# UI-NOTIFY-02 — Routine Notification Cleanup

Implemented on `integration/r05-sync-ui` in `/tmp/docnest-r05-integration` with the completed REL-02 work preserved as the integration baseline. No active writer was found, and the source inventory remained stable between initial inspection and editing.

## Files changed

Production:

- `code/apps/desktop/renderer/src/services/useInteraction.ts`: explicit per-intent pending-feedback policy, message ownership, and removal of five routine success strings.
- `code/apps/desktop/renderer/src/components/ActionFeedback.tsx`: supports announcement-only pending feedback while always rendering errors normally.
- `code/apps/desktop/renderer/src/styles/theme.css`: clips announcement-only messages out of the visual layout without removing them from the accessibility tree.
- `code/apps/desktop/renderer/src/features/dashboard/DashboardController.tsx`: applies routine feedback policy.
- `code/apps/desktop/renderer/src/features/project-details/ProjectDetailsController.tsx`: applies routine feedback policy.
- `code/apps/desktop/renderer/src/features/detailed-progress/DetailedProgressController.tsx`: applies routine feedback policy for retry/cancel.
- `code/apps/desktop/renderer/src/features/settings/SettingsController.tsx`: applies routine feedback policy.
- `code/apps/desktop/renderer/src/features/settings/Settings.tsx`: renders token-required validation once, with alert semantics on the input-associated helper.

Tests:

- `code/apps/desktop/renderer/src/services/useInteraction.test.tsx` (new): policy, duplicate guards, concurrent feedback ownership, retry, error visibility, clipboard feedback and live-region semantics.
- `code/apps/desktop/renderer/src/app/routine-feedback.test.tsx` (new): long-running live-adapter synchronization with repeated progress refreshes, Sync All, Retry/Cancel, global pause/resume and single accessible token validation.
- `code/apps/desktop/renderer/src/app/interaction-hardening.test.tsx`: retains existing safety assertions and updates routine-feedback expectations to announcements and confirmed state.
- This report.

## Removed and preserved feedback

Visible routine pending banners are suppressed for manual synchronization (all modes), Sync All, retry/cancel, project pause/resume, global pause/resume in Settings and Start at Login changes. Existing pending text remains available as a polite status announcement. The schedule popover already renders only action errors, so its behavior is unchanged.

Removed routine success banners: Project paused, Project resumed, Automatic work paused, Automatic work resumed, and Startup setting saved. State refresh and authoritative controls/badges remain intact.

Preserved: IPC errors, authentication validation, storage and data-safety warnings, loading feedback, SyncIssues and detailed failure evidence, REL-02 current-maintenance reporting and failure classification, recovery controls, clipboard feedback, Add Project validation/registration feedback, and consequential storage/removal confirmations. No notifications were added.

## Operation and error independence

The existing synchronous active-key guard and pending Set remain the operation state. Presentation policy only selects whether pending feedback is visually clipped. Errors never inherit announcement-only styling.

The feedback value now carries its owning action key internally. An unrelated action's pending feedback or successful completion cannot erase an existing error. A retry of the owning action can replace its error and clear it on success. Older completions also cannot clear another action's pending message. No timers, error queue, notification framework, IPC changes or synchronization semantics were introduced.

## Validation

- Focused renderer run: **81 tests passed across five files** (interaction policy, routine feedback, existing interaction hardening, schedule popover and REL-02 renderer classification).
- Full renderer regression: **426 tests passed across 39 files**.
- Seven relevant backend suites passed: `sync-scheduler`, `desktop-sync-coordinator`, `desktop-coordinator-shutdown`, `desktop-sync-schedule`, `r05-sync-ui-integration`, `rel02-failure-classification`, and `desktop-runtime-storage-policy`. These include the real runtime/coordinator, maintenance, persistence and scheduler regressions.
- TypeScript checking and production Vite build passed.
- Isolated Electron check passed: announcement-only pending feedback is absolutely positioned and clipped to a 1px box, remains in Chromium's accessibility tree, and does not hide nonroutine pending feedback or errors. The synthetic check used a temporary profile and did not load user credentials or application data.
- Diff and affected-file whitespace checks passed. A pre-edit SHA-256 inventory confirmed only the nine intended existing files changed and no prior file was removed. REL-02 implementation, tests, report, existing schedule popover, synchronization adapters, backend and shared contracts remained byte-identical to the integration baseline.

## Remaining issues outside this task

1. Historical SyncIssues can still appear beside an active run on Dashboard and Project Details. Keep the diagnostics; a separate presentation change should explicitly label and position them as the latest completed run. No history, issue classification or historical-callout suppression was changed here.
2. Multiple failures still use one feedback slot; a newer failure can replace an older failure. Error queuing or broader notification ownership is outside this focused cleanup. Unrelated successful actions now preserve the displayed error.
3. Broader storage-warning consolidation, clipboard feedback duration/location, lifecycle transport-error gaps and update feedback remain unchanged.
4. A manual VoiceOver pass remains useful to confirm spoken timing during long runs and retries. Native accessibility-tree presence and existing live-region semantics were verified automatically.

No commits, pushes, merges, rebases, branch switches, discarded changes or edits to other worktrees.
