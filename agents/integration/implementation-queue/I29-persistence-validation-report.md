# I29 — Persistence and Restart Recovery Validation

Final status: **PASS** (native Electron GUI validation unavailable as described below).

Tested base HEAD: `b50c4362e56562ba6f18dcbe753591a74d06bf6e`, with this session's I29 changes.
Environment: macOS / Darwin arm64, Node.js v20.17.0, Codex workspace sandbox.
Branch: `main`; clean preflight; I28 dependency complete. Host runner owns Git transport.

## Implementation

- Added strict versioned app-state repositories for one latest terminal run per project and one unfinished storage migration. Private exclusive temporary files are validated, flushed, closed, atomically replaced, and followed by a state-directory flush. Mutations serialize across repository instances.
- Latest records contain project identity, supported mode/outcome, timestamps and six safe numeric counts. Engine errors, content, evidence and removal candidates are excluded. Missing/malformed history creates no result. Concurrent completions retain other projects' records; write failures preserve previous durable state without relabeling the actual terminal outcome.
- Production restores registered projects' latest results before IPC and scheduling. Existing renderer outcome/count mapping and Retry modes remain intact. In-progress jobs are process-local; startup creates no resumed promise or synthetic terminal result.
- Successful unregister removes latest state after configuration succeeds. Failed unregister retains it. Registration clears stale unregistered identity state before publishing new configuration. Both storage strategies retain app-owned history independently of mirror paths; subsequent actual Full completion can replace it.
- Startup recovers existing local SafeFilesystem transactions offline, including paused projects, before automatic work. Recovery failures isolate the affected project; returning storage must establish safe committed state before the per-project block lifts. Existing cleanup also requires successful SafeFilesystem recovery before mutation.
- Move intent is durable before exclusive renames and records root/project directory identities. Restart uses committed settings as authority, verifies roots/registry/identities, and either exclusively restores the original pool or verifies the committed destination. Unprovable recovery retains the journal and blocks coordinator and runtime writers across restarts. No directory merging, overwriting, guessed repair, or configuration reversal after commit is introduced.
- Fresh selection preserves its existing configuration commit point without a move journal. Recovery UI retains its existing surface while avoiding claims that an unresolved pool is writable or that configuration necessarily stayed at the old root.

## Commands and results

| Validation | Result |
| --- | --- |
| Preflight I27 lifecycle/coordinator shutdown tests (including I28 native-appearance logic) | 33 passed |
| `node --test tests/integration/restart-recovery.test.cjs` | 40 passed, 0 failures/skips |
| Focused coordinator/shutdown/storage/removal/add-project/restart suite | 107 passed at the intermediate review gate; final core run includes all subsequent tests |
| `node --test tests/engine/*.test.cjs tests/integration/*.test.cjs` | 622 passed, 0 failures/skips |
| `npm --prefix code/apps/desktop/renderer run test:run` | 236 passed across 29 files |
| `npm --prefix code/apps/desktop/renderer run build` | PASS, including `tsc --noEmit` |
| `node --check` over repository code/test CommonJS files | 94 passed; subsequently edited recovery module/test rechecked |
| `git diff --check` | PASS |

The complete core suite compiles and executes the real macOS SafeFilesystem helper,
including transaction recovery, identity/path safety, conflict protection and native
mutation tests. No persistence or filesystem-recovery test was skipped.

The new restart suite includes successful/partial/failed/canceled results, all Retry
modes, counts, missing/corrupt history, staged/replacement failures, concurrent writes,
privacy filtering, unregister/registration and relocation. Production subprocesses
exit at intent-before-first-move, first move, partial moves, all-moves-before-settings,
and settings-before-journal-cleanup. Tests also cover occupied source paths, identity
and root mismatch, corrupt journals, committed-destination inconsistency, repeated
blocked restarts, manual/automatic/conflict gates, successful reconciliation, paused
offline local transaction recovery, unavailable-project isolation, protected local
edits, returning storage, and Fresh configuration commit semantics.

## Native Electron limitation

**VALIDATION_ENVIRONMENT_UNAVAILABLE**

Control probe: `code/apps/desktop/node_modules/.bin/electron --version`.
Electron itself exited with **SIGABRT** before DocNest behavior could execute.
Consequently native DocNest restart/lifecycle smoke checks and the Chromium appearance
harness (`tests/appearance/verify.cjs`) could not be exercised here. Native GUI rendering
and live appearance transitions are not claimed as passes. Deterministic I27/I28 tests,
renderer tests/build, and native SafeFilesystem execution passed. This narrow launch
limitation does not require `needs_review` under the queue README policy.

No live Notion access, production credentials, user mirror directories, or private
content were used. No shared renderer contract or product safety rule was changed.
No commit, push, pull, rebase, merge, or branch switch was performed. Only I29 was
implemented; no later task prompt was inspected or started.
