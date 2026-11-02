# SYNC-UI-04 — Automatic Sync Pause/Resume Control

Implemented in `/tmp/docnest-r05-integration` on `integration/r05-sync-ui`. No commits, pushes, branch changes, merges, rebases, or discarded changes.

## Files changed for this task

- `code/apps/desktop/renderer/src/components/SyncScheduleCountdown.tsx`: compact global action, play/pause icon, pending guard, existing actionable error feedback, Settings IPC invocation and confirmation.
- `code/apps/desktop/renderer/src/components/sync-schedule-countdown.css`: compact action styling using existing theme tokens and Button conventions.
- `code/apps/desktop/renderer/src/services/useSyncSchedule.ts`: exposes an awaitable authoritative refresh; serializes reads and includes a fresh read after an older in-flight poll.
- `code/apps/desktop/renderer/src/features/settings/settings.live.ts`: clears the Settings view cache when its last subscriber leaves, so returning to Settings observes navbar changes.
- `code/apps/desktop/main/src/sync-schedule.cjs`: read-only projection distinguishes global pause from individual project pauses.
- `code/apps/desktop/renderer/src/components/SyncScheduleCountdown.test.tsx`: focused interaction and refresh tests, alongside existing countdown regressions.
- `code/apps/desktop/renderer/src/features/settings/settings.live.test.ts`: cache invalidation and Settings navigation consistency regression.
- `tests/integration/desktop-sync-schedule.test.cjs`: validated Settings IPC/preload coverage, global/project distinction, active work and manual sync regression tests.
- `tests/integration/r05-sync-ui-integration.test.cjs`: all-project-paused assertion now expects globally running and explicitly verifies paused rows have no eligibility timestamps.
- This report.

## Behavior and integration

The action uses the existing `window.docnest.settings.perform({ type: "setGlobalPause", paused })` boundary. Existing command validation routes it to `syncCoordinator.setGlobalAutomaticPaused(paused)`. Shared contracts, preload, Settings IPC, coordinator, scheduler evaluation, intervals, concurrency, manual modes and retries are unchanged by this task.

The control reads the authoritative schedule status, independently of active-mode display and individual project row statuses. Globally running scheduling with all projects paused reads “Auto-Sync Running”; its rows remain paused and users can pause global scheduling. Unavailable schedule/API states disable the action with a concise explanation.

The action verifies the returned Settings pause state and awaits a schedule snapshot refresh. It also refreshes after errors in case persistence completed before IPC failed. No optimistic state or artificial countdown reset is used. Duplicate actions are blocked through the existing synchronous interaction guard until refresh completes. Existing keyboard, Escape, outside-click and focus behavior is preserved. Errors use existing ActionFeedback; success has no notification.

The navbar retains its existing five-second polling and focus/visibility refresh behavior for external Settings changes. Dashboard remount reads again. Settings reloads authoritative state on return. Resuming changes eligibility for a later scheduler evaluation and does not guarantee an immediate run. Project pauses remain intact; active work continues and manual sync remains available under existing rules.

## Validation

- Focused renderer: 37 tests passed across countdown and Settings live-service suites.
- Full renderer regression: 381 tests passed across 36 files.
- Relevant backend regression: 118 tests passed across scheduler, schedule IPC/projection, coordinator, shutdown and R05 integration suites.
- TypeScript: `npm run typecheck --prefix code/apps/desktop/renderer` passed.
- Production: `npm run build --prefix code/apps/desktop/renderer` passed (TypeScript and Vite).
- Diff integrity: tracked and affected untracked source/test whitespace checks passed. A SHA-256 inventory taken before editing confirmed only the nine intended existing files changed; all other pre-existing source/documentation files were preserved.

Coverage includes both action labels and commands, backend confirmation, refreshed absolute timestamps, an in-flight polling race, duplicate clicks, IPC rejection and unconfirmed response, retry, unavailable state, Enter/Space/ArrowDown/Tab/Escape/outside-click behavior, active work, manual sync while globally paused, one/all projects paused, no eligible projects, Settings changes while mounted, navigation remount, and existing countdown/scheduler regressions.

## Remaining manual QA

The already-running QA Electron app was left running. Native visual and VoiceOver QA of the new enabled action has not been performed. Reload/relaunch it against the new build to check the dark-theme dropdown and native focus/announcement behavior. External Settings changes are observed on the existing poll (up to approximately five seconds), or on focus/visibility refresh. No Notion network synchronization was needed for automated validation.
