# REL-03 — Actionable Synchronization Recovery

Implemented in `/tmp/docnest-r05-integration` on `integration/r05-sync-ui`, HEAD `9101643c54e1569540d2fa45003f8e13475d100b`. The owner confirmed Codex 1 had released the worktree. Branch, status, repository guidance, REL-02 and UI-NOTIFY-02 were reviewed before editing. A pre-task source inventory was saved outside the repository at `/private/tmp/docnest-rel03-baseline`.

No commits, pushes, branch switches, merges, rebases, or discarded changes. Tests used synthetic inputs and temporary state; no live Notion account, credentials, or production application state was used.

## Reproduced defects and causes

Before production changes, **20 of 25 backend reproduction cases failed** and **all 13 initial renderer reproduction cases failed**. Five backend cases already passed and remained regression guards for existing access/classification behavior.

- HTTP 401 and `unauthorized` were grouped with inaccessible content, producing page-sharing instructions.
- Every upstream TypeError was called malformed data, including fetch errors with a recognized network cause. Actual JSON parsing errors had only generic upstream classification.
- Safe page-level causes were discarded by issue projection even when the reader or engine retained them.
- Unavailable storage, detected permission failure, and some write failures were flattened. Native filesystem errors already carried structured errno evidence that was not used for recovery guidance.
- Asset source and download access failures were indistinguishable. A signed attachment download's 401 could therefore receive Notion connection/page-sharing advice.
- Pre-run IPC exceptions were swallowed and returned the old snapshot; invalid requests could reject through Electron without structured recovery information.
- Global automatic pause took condition precedence over project pause, hiding Resume while project pause still blocked manual synchronization.
- Historical cleanup and current maintenance could produce duplicate recovery callouts.

## Cause-to-recovery mapping

| Supported cause | Guidance and existing action |
| --- | --- |
| HTTP 401, missing credential | Reconnect Notion using Open Settings. |
| Explicit Notion disconnection | Reconnect Notion in Settings; do not promise that internet connectivity alone restores it. |
| HTTP 403/404 from Notion page or attachment-source access | Check sharing and whether the page was deleted. |
| Recognized network error/code or fetch cause | Restore the internet connection, then retry. |
| Explicit malformed data or invalid JSON | Explain unexpected Notion data and suggest trying Sync later. Unexplained TypeErrors remain safe generic upstream failures. |
| Exhausted 429/529 backpressure | Wait before trying again; automatic sync retries when enabled. No exact deadline is invented. |
| Storage unavailable | Reconnect the storage location; Open Settings is available. |
| Detected permission failure | Restore folder read/write permission; use the existing folder action. |
| Read-only/detected write failure | Make the location writable; use the existing folder action. |
| Detected full storage | Free space on that location; use the existing folder action. |
| Required attachment download failure | Check the attachment in Notion, then retry. A download's 401 is not treated as a revoked Notion connection. |
| Project pause, including simultaneous global pause | Resume the project. Global pause remains an automatic-work setting and does not independently block permitted manual sync. |
| Retry unavailable | Start a new Sync from the project. |
| Storage migration barrier | Wait for the storage operation to finish. |
| Project removed/unavailable, application stopping, invalid command | Return to Dashboard, reopen DocNest, or refresh the project respectively. |

Unrecognized/unsupported causes retain safe generic guidance. Known cause selection uses structured codes and bounded native/cause evidence, never raw exception-message matching. Numeric errno, paths, tokens, headers, and exception stacks do not cross the issue boundary.

## Implementation and IPC behavior

REL-02's issue shape, scopes, historical storage, and separate current-maintenance state are reused. Only allowlisted code values and a necessary command-result variant were added. The existing issue `code` now survives page-level projection. Native write/permission recovery evidence can accompany the existing engine failure category without changing mutation/durability decisions.

`sync.perform` returns its normal snapshot for an executed run, including a failed run or failed latest-result persistence. A rejection before execution instead returns `{ rejection: <safe issue> }`. Invalid requests are rejected before project-state access. Rejections are never written as runs, never produce page counts or fake completion times, and do not replace history. The unchanged preload passes this response through.

Live adapters convert only this structured rejection into a local safe error. The existing ActionFeedback error slot displays its recovery instruction. Ordinary unknown transport exceptions still receive generic sanitized feedback. Refresh attempts do not replace a known rejection with a raw snapshot error. Sync All still attempts remaining eligible projects after an individual structured rejection and reports one safe rejection afterward. Existing synchronous pending guards and the coordinator's single writer remain authoritative.

`SyncIssues` shows the primary recovery instruction immediately and retains bounded expandable evidence. Settings navigation is connected on Dashboard, Project Details, and Detailed Progress. Progress also routes folder inspection and Resume Project through existing project IPC. A current cleanup notice replaces duplicate cleanup guidance without modifying stored diagnostics. Current availability guidance preserves unrelated historical ownership diagnostics.

UI-NOTIFY-02's routine pending/success suppression and feedback ownership remain intact. No notification system, notification component, timer, or error queue was added. The Dashboard avoids repeating its global storage callout beside a configured project's storage callout.

## Execution and compatibility

- No synchronization algorithm, mode, scheduling interval, concurrency limit, request queue, backoff duration, or retry policy changed.
- Reader and asset retry decisions remain as before. In particular, previously non-retryable TypeErrors remain non-retryable even when a recognized cause now supplies an accurate network classification. Existing coded-network retry eligibility remains intact.
- The existing transport still enforces actual cooldowns for requests, including manual retries. Presentation does not invent a retry deadline or add a new eligibility policy.
- Filesystem safety operations, recovery gates, mutation-state evidence, and durability checks are unchanged. Permission/write classification uses reliable structured OS/native evidence; uncertain cases stay generic.
- Latest-run schema and atomic persistence implementation are unchanged. Existing stored records remain readable and are not heuristically reclassified or rewritten. Old issues without cause metadata retain their original kind and safe fallback guidance.
- Normal sync/get responses and sync commands remain unchanged. The rejection response is a minimal extension justified by reproduced swallowed/unsafe pre-run failures; the integrated renderer handles it explicitly.
- Updated readers accept old records. Older binaries with strict validators may reject records containing newly allowlisted cause codes, as with REL-02's optional metadata extension. Binary downgrade compatibility is not provided.

## Changed files relative to the pre-task worktree

Backend/shared production:

- `code/apps/desktop/main/src/sync-ipc.cjs`
- `code/apps/desktop/main/src/sync-runtime.cjs`
- `code/packages/shared-contracts/src/sync-issues.cjs`
- `code/packages/sync-core/src/notion-reader.cjs`
- `code/packages/sync-core/src/asset-retriever.cjs`
- `code/packages/sync-core/src/sync-engine.cjs`

Renderer production:

- `code/apps/desktop/renderer/src/services/sync-recovery.ts` (new targeted mapping and rejection helper)
- `code/apps/desktop/renderer/src/services/useInteraction.ts`
- `code/apps/desktop/renderer/src/desktop.d.ts`
- `code/apps/desktop/renderer/src/components/SyncIssues.tsx`
- `code/apps/desktop/renderer/src/app/DocNestApp.tsx`
- `code/apps/desktop/renderer/src/features/dashboard/Dashboard.tsx`
- `code/apps/desktop/renderer/src/features/dashboard/ProjectCard.tsx`
- `code/apps/desktop/renderer/src/features/dashboard/dashboard.live.ts`
- `code/apps/desktop/renderer/src/features/project-details/ProjectDetails.tsx`
- `code/apps/desktop/renderer/src/features/project-details/ProjectDetailsController.tsx`
- `code/apps/desktop/renderer/src/features/project-details/project-details.live.ts`
- `code/apps/desktop/renderer/src/features/detailed-progress/DetailedProgress.tsx`
- `code/apps/desktop/renderer/src/features/detailed-progress/DetailedProgressController.tsx`
- `code/apps/desktop/renderer/src/features/detailed-progress/detailed-progress.live.ts`
- `code/apps/desktop/renderer/src/features/detailed-progress/detailed-progress.types.ts`

Tests/documentation:

- `tests/integration/rel03-recovery.test.cjs` (new)
- `code/apps/desktop/renderer/src/components/rel03-recovery.test.tsx` (new)
- `tests/engine/notion-reader.test.cjs` (pagination network classification assertion; incompleteness guard retained)
- `tests/engine/sync-reconciliation-engine.test.cjs` (two permission/write safety regressions added)
- This report.

No test was removed. The original attachment-source access expectation remains intact. REL-02 tests and UI-NOTIFY-02 tests/report remain byte-identical to the pre-task worktree.

## Validation

Final validation passed with no unresolved test failures:

- **257 backend/coordinator/IPC/scheduler tests passed** across 13 files. Includes 34 REL-03 cases, REL-02 regressions, reader, asset retrieval, shared Notion rate limiting, coordinator, shutdown, status, schedule projection, policy, and R05 integration.
- **129 storage/restart/engine tests passed** across `desktop-runtime-storage-policy`, `restart-recovery`, `sync-reconciliation-engine`, and `runtime-storage-integration`. Includes byte preservation, unchanged revision on denied writes, durable cleanup, recovery, and atomic history failure.
- **453 renderer tests passed across all 40 files**, including 27 targeted REL-03 cases and the unchanged UI-NOTIFY-02 and REL-02 regression suites.
- Standalone TypeScript checking and production Vite build passed.
- Diff integrity and new-file whitespace checks passed.

Coverage spans authentication, genuine page access, missing credentials, recognized/unknown TypeErrors, malformed responses, exhausted rate limits, operational retry rejection, unavailable/read-only/full/permission-denied storage, required assets, combined pause flags, maintenance deduplication/recovery, history preservation, live-adapter rejection handling, duplicate guards, and Settings navigation callbacks. Synthetic real-runtime permission checks verify the cause survives startup recovery without reading credentials or issuing a Notion request.

The 370-file baseline inventory verified that only the 22 intended existing files changed; 348 remained byte-identical. The mapping helper, two regression files, and this report are the four new files. Branch and HEAD remained unchanged.

## Remaining limits and next steps

- Broader Q-01 transient-feedback reconciliation remains for REL-04. No new background-success reconciliation or feedback queue was implemented.
- Old records lacking cause metadata cannot reliably distinguish a historical 401 from access denial or unavailable storage from permission failure. They are preserved until a real new run supplies evidence.
- REL-02's existing bounded issue-detail/issue-total limitations remain unchanged.
- Manual macOS/VoiceOver review of recovery navigation remains useful; this task used automated synthetic validation and production builds.
- REL-04 can proceed from this validated state after owner handoff. No further implementation, commit, or push was performed here.
