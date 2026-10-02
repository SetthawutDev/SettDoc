# I26 core-system test report

Final status: **PASS**. All I26 core gate criteria are satisfied.

## Tested revision and environment

- HEAD: `62e2a89e57826f76f39af37c156328328c01fb0f`, plus the I26 working-tree changes.
- Supported macOS/Darwin arm64 environment; Node 20.17.0, npm 10.8.2,
  Apple clang 17.0.0 / Xcode Command Line Tools.
- Resumed on `main` from the existing report and uncommitted I26 changes as
  instructed. I23–I25 are done. No pull, branch change, commit, or push.

## Owner decision applied

Normal `managed_removal` captures only positively verified managed files through
native SafeFilesystem transactions, advances ownership safely, and retains
quarantine/recovery evidence. Empty mirror directories may remain. Directory
pruning and a directory-cleanup recovery protocol were not added to managed
removal; separately defined whole-project cleanup remains outside this change.

The two historical directory-cleanup tests were stale. Their replacements verify
retained empty directories and safe, idempotent restart observation with retained
quarantine evidence. Existing protection tests for modified Markdown/assets,
conflicts, child pages, unmanaged neighbors and nested content remain in place.

## Defects and regression coverage

- Baseline backend/core run: **469 passed, 78 failed, 0 skipped**. The three legacy
  suites omitted mandatory SafeFilesystem dependencies. Added
  `tests/helpers/native-storage.cjs`, which compiles the real production helper
  with strict warnings as errors in a temporary directory and cleans it up.
- The initial repaired run left 10 failures: eight obsolete JavaScript
  `rename`/cleanup fault interceptions or observers, plus the two stale directory
  expectations. Migrated them to native transaction checkpoints and `moveExclusive`
  boundaries; no legacy unsafe fallback was introduced.
- The migrated no-mutation failure exposed a **production defect**:
  `SafeManagedMutationCommitter` retained the affected participant index in a
  `mutation_not_applied` terminal record, but its validator rejected that index.
  The narrow fix accepts that evidence, consistent with its transition rules and
  the single-page validator. Path, identity, ownership, phase-state, and transition
  checks remain enforced. The regression reproduces the former
  `INVALID_TRANSACTION`, then verifies unchanged committed bytes/manifest,
  persisted failure evidence, and safe restart behavior.
- Native interruption regressions now cover the Markdown move, partial asset
  moves, all moves before manifest publication, and publication before recording
  completion. They verify forward recovery, no replay of proven moves, unchanged
  manifest until publication, all active managed paths absent and captured before
  advancement, retained quarantine bytes, and survival of an unmanaged asset
  neighbor. Completed recovery is idempotent.
- Conflict replacement and relocation injections now fire at native transaction
  checkpoints and explicitly assert the injection occurred. Protected local
  bundles/conflicts and the prior committed relocation path remain preserved.

## Commands and final validation

- Focused: `node --test tests/engine/sync-reconciliation-engine.test.cjs tests/engine/conflict-resolution.test.cjs tests/engine/safe-managed-removal.test.cjs`.
  Before the production repair: 79 passed, 1 failed; after repair: 80 passed,
  0 failed, 0 skipped.
- Full backend/core: `node --test tests/engine/*.test.cjs tests/integration/*.test.cjs`.
- Renderer directory: `npm run test:run`; `npm run build` (includes `tsc --noEmit`).
- CommonJS: `node --check` on each repository `.cjs` under `code` and `tests`,
  excluding dependencies and build output: 79 files passed.
- Native checks are included in the full backend/core command: strict production
  and test-hook helper compilation, native races/path boundaries, conservative
  mutation/durability results, transaction recovery, and absence of test hooks in
  the production helper.
- `git diff --check`.

| Final gate | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| Focused repaired suites | 80 | 0 | 0 |
| Full backend/core, native safety and desktop integration | 547 | 0 | 0 |
| Renderer (28 files) | 229 | 0 | 0 |
| CommonJS syntax files | 79 | 0 | 0 |

Renderer production build and TypeScript checks passed.

## Coverage and limitations

The full gate covers add-project identity/collision checks, sync modes,
coordination/scheduling/progress/cancel/retry, reader failures/rate limiting,
assets/hierarchy/reconciliation, local-data/conflict protection, storage migration,
project removal, persisted settings/registry/ownership/conflicts, desktop IPC
security/contracts, and renderer navigation/interaction behavior.

No intentional skips, private Notion workspaces/content, production credentials,
live external services, or release packaging. Deterministic synthetic fixtures and
native helpers establish the tested local contract; they do not claim live Notion
or release-distribution certification. No post-core task was started.

Queue status: I26 **done**. No unexplained core failures or unresolved product
decisions remain. Working-tree changes are ready for the host runner to commit
and push; no commit or push was performed.
