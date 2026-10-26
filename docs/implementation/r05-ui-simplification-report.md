# DocNest V2 R05 — UI Simplification implementation report

Engineering implementation and automated checks complete; owner verification remains pending.

- Branch: `refactor/r05-ui-simplification` in isolated checkout `/tmp/docnest-r05`.
- Exact baseline: `3da1b7a59033fbc9e3c717be5392f0af76bffe2c`.
- Implementation commit: `cd4ce773a75f0ee7011fd463f914a9091985e230`.
- Authority: the owner-requested R05 Unit Specification in Notion. Scope is R05.1–R05.4 only.

## Changes

- **Routine Sync:** `SyncAction`, Dashboard/Project Card and Project Details now expose ordinary Sync/Sync All buttons. Renderer intents omit modes. Sync All uses sequential routine requests, skips paused/active projects, and suppresses duplicate starts. Cancel remains available during pending manual and retry runs. Detailed Progress keeps live counts, elapsed time, Cancel and valid Retry without technical mode labels.
- **Conflict removal:** removed UI-06 components, services, navigation, review controls, review fixtures and conflict-dependent conditions. Removed the preload/main conflict IPC and its shared channel contract. Internal legacy validation moved to `main/src/legacy-conflict-command.cjs` solely for runtime compatibility; historical manifests, migration evidence and native behavior are retained.
- **Live status:** Dashboard, Project Details and Detailed Progress poll their existing snapshot adapters every second only while subscribed. Periodic refreshes do not overlap. Request revisions prevent slow old reads overwriting newer or optimistic state. Unsubscription removes timers. Dashboard registrations/removals, pauses, connection/storage changes and background runs refresh in place; latest outcome remains separate from current activity. Canceled is distinct from Failed, and partial/inconsistent results show Attention rather than Synced.
- **Issue evidence:** runtime projects only allowlisted categories and managed relative paths from the already-loaded project manifest. Coordinator adds grounded cleanup/recovery evidence. Latest-run history retains bounded issues across restart. Shared `SyncIssues` renders one summary, expandable details in Project Details/progress, and a compact Dashboard explanation. Unknown causes/locations remain explicitly unknown.

## Contract changes

| Boundary | Change |
| --- | --- |
| Sync command | Added exact `{type:"requestSync",projectKey}` → coordinator `requestSync(projectKey)`. Existing explicit `runProject` modes, Cancel and Retry remain supported. |
| Sync snapshot | Added terminal `canceled`, bounded `issues` and `issueCount`; removed interactive `hasConflict`. Each issue has `kind` and optional validated UUID `pageId` / managed `relativePath`. |
| Issue bounds | At most five details; relative Markdown paths at most 512 characters, with absolute/traversal/control-character paths rejected. Exception messages, stacks, credentials and Notion source content are excluded. |
| History | Optional `issues` extension to existing schema version 1; pre-R05 records remain readable without migration. Counts without evidence receive an unknown-details presentation. |
| Conflict IPC | Removed renderer API/channels/registration. Legacy runtime/storage compatibility remains internal and covered by safety tests. |

## Verification

Commands ran from the isolated checkout on macOS. Renderer was built before the backend/integration packaging tests.

| Command | Final result |
| --- | --- |
| `npm --prefix code/apps/desktop/renderer run test:run -- src/features/dashboard src/features/project-details src/features/projects src/features/detailed-progress src/components/SyncIssues.test.tsx src/app/DocNestApp.conflicts.test.tsx src/app/interaction-hardening.test.tsx` | 114 passed, 11 files. |
| `node --test tests/integration/r05-sync-status.test.cjs tests/integration/desktop-sync-ipc.test.cjs tests/integration/desktop-runtime-storage-policy.test.cjs tests/integration/desktop-conflicts.test.cjs` | 22 passed; native-backed synthetic mirrors, including ownership uncertainty and restart. |
| `node --test tests/integration/r05-sync-status.test.cjs` | 4 passed after replacing the test identifier with a synthetic UUID. |
| `node --test --test-name-pattern='restored latest uses' tests/integration/restart-recovery.test.cjs` | 1 passed, 39 intentionally filtered out. Updated the legacy fixture expectation: stored success with failed-page counts is Attention/retryable; canceled remains Canceled. |
| `node --test tests/engine/*.test.cjs tests/integration/*.test.cjs` | 807 passed; zero failed/canceled/skipped (184.6 seconds), including packaging stage and native helper architecture checks. |
| `npm --prefix code/apps/desktop/renderer run test:run` | 238 passed, 30 files. |
| `npm --prefix code/apps/desktop/renderer run build` | TypeScript typecheck and Vite production build passed. |
| `git diff --check` | Passed. |

The first full backend run found the legacy restart assertion described above (806 passed, 1 failed); the corrected full run is recorded in the table. Initial renderer runs similarly identified obsolete mode/conflict assertions, which were migrated before the final passing gate.

## Limits and safety

- Detection uses the existing snapshot IPC with one-second polling, not push events. A very short run may first appear as a completed outcome. No new scheduler/job queue was introduced.
- Details are capped at five. Newly discovered pages without a managed file path use a validated Notion page URL when available; otherwise location and cause are explicitly unavailable. This is a small evidence projection, not an exhaustive error catalog.
- Tests use isolated temporary state and synthetic Notion responses. No real user mirror was read, migrated or modified; no live Notion synchronization or Electron GUI/visual QA was performed.
- No synchronization engine, native mutation, archive-first deletion, migration approval or Keychain policy change. No dependency/lockfile changes or audit fixes. No main modification/merge, release, R06 or R07 work.
