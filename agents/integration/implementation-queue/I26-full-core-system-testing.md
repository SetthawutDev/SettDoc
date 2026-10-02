# I26 — Full Core System Testing

## Preflight

- Confirm I23, I24, and I25 are `done`.
- Require a clean `main` worktree and pull latest `origin/main`.
- This task validates and repairs the defined core product. It must not invent new requirements.

If a failure exposes an ambiguous product decision rather than an implementation defect, stop with `NEEDS_REVIEW`.

## Goal

Run the formal core-system validation gate for DocNest after feature completion.

The system under test must answer this end-to-end question:

> Can a user add a Notion project, sync it reliably, understand what happened, handle failures/conflicts, change storage safely, and remove the project without losing protected local data?

## 1. Restore a trustworthy test gate

Earlier iterations documented pre-existing failures in reconciliation/conflict suites caused primarily by missing SafeFilesystem test dependencies.

For the formal gate, those failures may no longer be ignored merely because they predate I26.

First:
- run the complete relevant test suites;
- classify failures as test-infrastructure defect, real production defect, platform-specific unsupported case, or intentionally skipped case;
- repair test infrastructure needed to exercise existing production safety behavior;
- do not weaken assertions to make tests green;
- do not bypass SafeFilesystem requirements in production code.

The final report must distinguish any intentional skips from passing tests.

## 2. Core engine/system scenarios

Cover with existing tests plus focused additions where gaps exist:

### Add Project
- valid root;
- inaccessible root;
- duplicate root;
- ancestor/descendant overlap;
- safe mirror naming/collision handling;
- Sync Now;
- Sync Later.

### Synchronization
- initial Full;
- Incremental;
- Refresh Hierarchy;
- automatic scheduling;
- manual sync;
- progress;
- Cancel;
- Retry;
- rate limits/transient failures;
- unavailable storage;
- partial page failures;
- assets;
- hierarchy/path changes;
- safe reconciliation/removal candidates.

### Local-change safety
- locally modified Markdown;
- locally modified managed assets;
- unmanaged neighboring files;
- conflict detection;
- Keep Local;
- Replace with Latest Notion;
- Later;
- stale conflict decisions;
- multiple conflicts.

### Storage change
- Move Existing Mirrors;
- Create Fresh Mirrors;
- active-run coordination;
- failed pre-commit move;
- target collisions;
- preservation of user/unmanaged content.

### Project removal
- Keep Local;
- Delete Managed;
- active-run cancellation/drain;
- modified/conflicted/unmanaged file preservation;
- retry after operational cleanup failure.

### Restart/persistence boundaries
Verify persisted configuration and mirror state survive process/repository reconstruction where the product currently promises persistence.

Do not add latest-run persistence if it remains intentionally post-core.

## 3. Desktop integration

Exercise production contracts from renderer/preload/main/runtime where practical.

Verify:
- renderer cannot provide arbitrary filesystem mutation paths;
- invalid IPC command shapes are rejected;
- credentials are not exposed to renderer;
- current unresolved conflict state is separate from historical sync results;
- project-operation barriers prevent races during destructive/migration operations;
- Dashboard/Project Details refresh after state-changing operations.

## 4. Renderer/system UX

Run the full renderer suite and production navigation tests.

Validate:
- no dead visible controls;
- pending/duplicate protection;
- success/failure feedback;
- empty states;
- Add Project → Dashboard;
- Dashboard/Project → Detailed Progress;
- conflict origin/return;
- Remove Project completion;
- Settings → Change Storage → Settings.

## 5. Build/static/native checks

Run all repository-supported:
- backend/engine/integration test suites;
- renderer tests;
- TypeScript typecheck;
- renderer production build;
- CommonJS syntax checks;
- native SafeFilesystem compilation/tests applicable on macOS.

Do not add release packaging/update-system work.

## 6. Fix policy

You may fix defects discovered by these tests when the expected behavior is already defined by completed I18–I25 requirements.

For each fix:
- add or retain a regression test;
- preserve safety invariants;
- avoid unrelated refactors.

Stop with `NEEDS_REVIEW` for requirement ambiguity or a change that would alter product scope.

## 7. Pass criteria

The core gate passes only when:

- all required runnable core tests pass;
- no unexplained reconciliation/conflict failures remain;
- renderer tests/build/typecheck pass;
- native safety checks pass on the supported development platform;
- any intentional skip is documented with a concrete reason and is not masking a core feature failure.

## 8. Final test report

Create a concise report at:

```text
agents/integration/implementation-queue/I26-system-test-report.md
```

Include:
- commit/HEAD tested;
- suites/commands run;
- counts;
- defects found and fixed;
- intentional skips/limitations;
- final PASS or NEEDS_REVIEW status.

Do not include secrets, private Notion content, or local user paths.

## Out of scope

Do not implement:
- Menu Bar;
- background lifecycle/explicit quit;
- Light/Dark mode;
- latest-run persistence;
- update checking;
- DMG/Homebrew/release automation;
- unrelated feature expansion.

## Completion

Recommended commit:

```text
test(system): complete core system validation
```

Update `queue.yaml`: I26 → `done`.

Push `main` and stop. Do not begin post-core lifecycle or release work automatically.
