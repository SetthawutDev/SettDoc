# R03 — Simplified Add Project implementation report

Date: 2026-10-25 (Asia/Bangkok)

Status: Implemented; automated validation and scoped security audit pass. Real-account manual acceptance remains with the owner. R04 was not started.

## Baseline, authorization, and source control

- Repository: `SetthawutDev/DocNest`.
- Baseline: `review/pre-v2-baseline` at `4fb55bd1069bce855d87999ce070249ca7691271`, verified on GitHub and after cloning.
- Branch: `refactor/r03-simplified-add-project`, under the owner's explicit one-time branch exception. Integration instructions apply; AGENTS.md was not changed.
- Implementation commit: `f4c69b8ec1914231882cec07b118a96987c09e59`.
- Isolated clone: `/tmp/docnest-r03-isolated` (macOS canonical path `/private/tmp/docnest-r03-isolated`). Existing worktrees and their uncommitted files were not edited.
- This report is committed separately after the implementation. The final handoff records the branch tip containing both commits.
- No merge, rebase, force-push, application packaging, installation, release, or Small Widget work.

Authorities: [R01 requirements](https://app.notion.com/p/403fce2976e8813e9441eef2ab2ce2e2), [R02 architecture](https://app.notion.com/p/403fce2976e881e4ab5fd5a6d4883b40), [R03 specification](https://app.notion.com/p/403fce2976e8815abe45ee413463e074).

## Root cause and implementation

The previous Add Project validator invoked `NotionHierarchyDiscovery.discover()` for the candidate and configured project roots to reject ancestor/descendant relationships. Registration called the validator again, repeating the metadata and descendant reads. The work scaled with complete tree size and number of configured projects.

Validation now parses an HTTPS Notion URL, retrieves one root page, verifies its returned identity, regular-page type, accessibility/deletion flags and title, checks normalized exact duplicates, inspects storage, and proposes a safe unique folder. There is no discovery import or block-child iteration in Add Project. Parent and descendant roots are permitted as independent projects.

Registration reuses validated root metadata, rereads credentials, and runs through the existing coordinator registration barrier. Inside the settings repository's serialized mutation it reloads the registry, rejects normalized duplicate roots, verifies the expected connection and destination, checks destination device/inode/canonical identity, and selects a name against both registered folders and existing filesystem entries. Case-insensitive and NFC-equivalent names collide. Long titles are bounded by UTF-8 byte length. Notion identity comparisons share one normalization helper; stored IDs retain the API's spelling for compatibility with the existing sync engine.

Folder reservation is a durable registry namespace reservation, not physical directory creation. Registration never creates, overwrites, renames or deletes mirror content, including for Sync Later, so a crash cannot leave registration-created mirror folders behind. Destination inspection is read-only and rejects a final symlink, walks the resolved directory components, and detects identity changes during inspection. Existing files, directories and symlinks occupy their names and cause a new suffix. Actual sync retains all existing containment, no-follow, native filesystem and manifest ownership checks.

Sync Now invokes one initial `full` run after registration. Sync Later invokes none. Both synchronous start errors and asynchronous synchronization failures leave the registered project intact. Existing coordinator shutdown and storage-change barriers remain in use.

The compact modal, review title/path, first-sync choice, actionable errors and keyboard behavior remain. Validation shows root, registry or destination checks and preserves the shared Notion cooldown message. Scan counters, hierarchy/overlap stages and the superseded overlap prohibition were removed. Invalid progress is ignored safely; completion and error recovery clear the validating state and polling cannot overwrite a final result.

## Files changed

Production:

- `code/apps/desktop/main/src/add-project-ipc.cjs` — metadata-only validation and scoped registration context.
- `code/packages/storage/src/project-registration.cjs` — shared identity/naming helpers and destination inspection (new).
- `code/packages/storage/src/settings-repository.cjs` — serialized normalized-root/folder uniqueness and registration checks.
- `code/apps/desktop/renderer/src/desktop.d.ts` — simplified progress and duplicate failure types.
- `code/apps/desktop/renderer/src/features/add-project/AddProject.tsx` — remove obsolete overlap error.
- `code/apps/desktop/renderer/src/features/add-project/ValidationProgress.tsx` — simple accessible validation state.
- `code/apps/desktop/renderer/src/features/add-project/add-project.css` — remove unused scan-counter styling.
- `code/apps/desktop/renderer/src/features/add-project/add-project.live.ts` — progress sanitization and error recovery.
- `code/apps/desktop/renderer/src/features/add-project/add-project.mock.ts` — remove superseded overlap behavior.
- `code/apps/desktop/renderer/src/features/add-project/add-project.types.ts` — remove overlap failure type.

Tests and documentation:

- `code/apps/desktop/renderer/src/features/add-project/ValidationProgress.test.tsx`.
- `code/apps/desktop/renderer/src/features/add-project/add-project.live.test.ts`.
- `code/apps/desktop/renderer/src/features/add-project/add-project.test.tsx`.
- `tests/appearance/fixtures.tsx`.
- `tests/engine/settings-project-registry.test.cjs`.
- `tests/integration/desktop-add-project.test.cjs`.
- `tests/integration/desktop-notion-rate-limit.test.cjs`.
- `tests/performance/r03-add-project-requests.cjs` (new, reproducible comparison).
- `docs/implementation/r03-simplified-add-project-report.md` (this report).

The existing IPC command schema in `desktop-add-project.cjs` already expresses validation and registration with Sync Now/Later and needed no change. `sync-coordinator.cjs`, `sync-runtime.cjs`, `notion-request-queue.cjs`, the synchronization engine/converter/assets, native helper, manifests, conflict handling, scheduler, Dashboard, Details, Settings and packaging source were unchanged.

## Automated coverage and results

Tests cover valid/invalid URL formats and hostile syntax; inaccessible, deleted and malformed roots; normalized duplicate IDs; independent parent/child roots; identical titles; case-insensitive folder collisions and Unicode/byte-safe naming; concurrent same/different-root submissions across service/repository instances; credential, connection and destination changes before/during registration; missing/unwritable/replaced storage; unmanaged files/directories/symlinks; settings-write failure; coordinator storage/shutdown barriers; Sync Now/Later; initial start and asynchronous sync failure; metadata identity spelling; live validation completion, stale polling, malformed progress, IPC error recovery and retry; and unchanged shared rate-limit/cooldown/retry behavior.

Commands were run from the isolated clone:

| Command | Result |
| --- | --- |
| `node --test tests/engine/*.test.cjs tests/integration/*.test.cjs` | 683 passed, 0 failed, 0 skipped on the committed implementation. |
| `node --test tests/integration/desktop-add-project.test.cjs tests/integration/desktop-notion-rate-limit.test.cjs tests/engine/settings-project-registry.test.cjs` | 99 passed, 0 failed. |
| `npm --prefix code/apps/desktop/renderer run test:run` | 244 passed across 30 files, 0 failed. |
| `npm --prefix code/apps/desktop/renderer run typecheck` | Passed. |
| `npm --prefix code/apps/desktop/renderer run build` | Passed; renderer assets only. |
| `node tests/performance/r03-add-project-requests.cjs` | Passed; request counts below. |
| Electron `tests/appearance/verify.cjs add-project add-project-validating add-project-cooldown` | All three surfaces passed in Light and Dark; runtime appearance transition passed. |
| `git diff --check` and staged equivalent | Passed. |

Renderer dependencies were copied into the isolated clone from the existing dependency directory; no dependency versions or lockfiles changed. Appearance tests used the existing Electron executable with isolated synthetic fixtures and a temporary profile, without initializing app services or reading real credentials.

The first broad run had 679 passes and one missing-build-input failure in the existing packaging staging regression (`renderer/dist/index.html` absent in the fresh clone). After the renderer build, the rerun passed all 680 then-present tests. Three additional registration safety cases were subsequently included in the 99-test focused pass and the final committed-source broad run. No failing test was suppressed. Packaging regressions only exercise staging/configuration/native-helper fixtures; no .app or DMG was built.

## Before/after API request counts

The reproducible comparison loads the baseline Add Project entrypoint from the pinned Git object and the implemented entrypoint against identical synthetic readers/storage. The fixture has 30,000 nested paragraph blocks beneath the candidate, plus two configured roots. Counters measure Notion API-adapter method calls and hierarchy-discovery calls, not elapsed time. Sync Later isolates Add Project from actual synchronization.

| Operation | Before metadata | Before block lists | Before traversals | After metadata | After block lists | After traversals |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Validate | 4 | 30,002 | 3 | 1 | 0 | 0 |
| Registration, additional | 4 | 30,002 | 3 | 0 | 0 | 0 |
| Total | 8 | 60,004 | 6 | 1 | 0 | 0 |

The integration performance test independently asserts one metadata request and zero block-list requests/discovery calls over the connected 30,000-block fixture. Transport retries are tested separately: a 429 followed by success produces exactly two attempts for the single metadata operation, with the existing shared cooldown and no multiplied reader retry. These are synthetic request counts, not a claim about real-account latency.

## Security audit

PASS for the R03 change scope. Changed files were reviewed and checked against the permitted source/test paths. A credential-pattern scan found no private keys, Notion secrets or GitHub tokens; all test IDs/tokens/content are synthetic. No new document-content logging or Notion writes were added. Validation credentials stay in process memory and are excluded from snapshots and persisted settings. Registration performs no mirror filesystem mutation. Protected subsystem diffs against the baseline are empty, including rate limiter, sync runtime/coordinator, sync-core, platform/native helper, packaging and agent instructions. Generated renderer/staging/native test outputs and dependency directories are ignored and not committed.

## Remaining risks and manual acceptance

No new unresolved product decision was identified for R03. R04/R05 migration, recovery/archive retention, DMG launch/signing and Small Widget approvals remain outside this unit.

- Root metadata is cached between validation and registration; remote title/permission changes are handled by the subsequent sync. Registration does not repeat the Notion read.
- Namespace serialization covers registrations/settings mutations in the desktop process, including separate repository instances using the same settings path. It is not an operating-system lock against arbitrary external processes.
- An external actor can create/replace storage entries after read-only inspection or after registration. Add Project never mutates those entries; subsequent sync continues to rely on its existing filesystem/manifest safety. This unit does not replace or expand that engine policy.
- Native regression tests and synthetic Electron appearance checks passed; they do not establish real Notion latency or removable-drive behavior on every supported filesystem.

Owner checks still required on a Mac with Notion access: add a small root, a large root, a nested root beneath an existing project, and another root with the same title; confirm one initial Full for Sync Now and none for Sync Later; inspect independent folders and manifests in Finder; confirm previous mirrors and unmanaged files remain intact; exercise cancel/close, token access errors, unavailable/removable storage, and understandable retry behavior. No live user mirror was modified during automated validation.
