# R04B1 — Manifest Migration Foundation

Date: 26 October 2026. Status: implemented and validated on synthetic macOS fixtures only. Runtime activation, real-mirror migration and R04B2 are outside this change. Owner integration review remains required.

## Authority and isolation

Read [R01](https://app.notion.com/p/403fce2976e8813e9441eef2ab2ce2e2), [R02](https://app.notion.com/p/403fce2976e881e4ab5fd5a6d4883b40), [R04B](https://app.notion.com/p/405fce2976e881caa45bcd72ddd450b5), and the complete [R04B1 specification](https://app.notion.com/p/405fce2976e88193bc20db5c967e3b8b). The narrower B1 specification and owner's Notion-authoritative policy govern conflicting historical wording.

The original checkout was on `main`; read root and integration AGENTS.md. Used the explicit one-time exception for `refactor/r04b1-migration-foundation`. Created a separate remote clone at `/tmp/docnest-r04b1-20261026`, verified baseline `5f1f6503bfd8d357f60f1bbcebe87507535c7bf4`, then created the authorized branch at that exact commit. The pre-existing `/tmp/docnest-r04b1` directory was preserved. No existing worktree, branch, uncommitted work, AGENTS.md, shared contract, UI, sync engine, coordinator, packaging source, native helper or settings repository was changed. No merge, rebase, force-push, dependency installation, app packaging command, app installation or release was performed. The required full integration suite includes its existing staging/native-build fixtures.

Notion remains the sole source of truth. No local-edit backup, merge decision, watcher, new conflict UI or new production removal flow was added. All foundation operations require `synthetic: true` and a direct temporary-directory fixture whose basename starts with `docnest-r04b1-`; this is a laboratory guard, not authorization to copy or migrate a real user's data.

## Architecture findings and reuse

The manifest is `{version:1,pages:[],projects:[]}`. Existing `validateManifest` rejects unknown top-level/page/asset/project fields, malformed hashes, invalid hierarchy, duplicate identities and normalized case-colliding managed paths. Ownership is expressed by project/page identity, `ownershipId`, managed paths and committed hashes. Older entries may lack ownership identity; inventory rejects these as uncertain instead of manufacturing authority.

`sourceMap` is optional but validated against page identity/hash when present. Assets carry reference/block identity, path, hash and required status. Legacy `unresolved` and `keep_local` fields contain observed hash evidence; inventory labels them without interpreting them as a continuing local-content override.

`SyncProjectStorage.load` invokes recovery and then `entryIsActive`, so it cannot serve as a read-only inventory API. The new inventory instead reuses the validators and direct inspection methods without acquiring locks, creating directories, invoking recovery, requesting Notion or logging content. It hashes only manifest-owned files, including required assets through existing SHA-256 detection, and checks optional asset paths too. It does not enumerate unrelated document directories.

There are four existing journal families: legacy `.docnest/page-commit-intent.json` versions 1–4; immutable manifest records in `.docnest/transactions`; native page/bundle records in `.docnest/page-transactions`; and relocation/removal records in `.docnest/managed-mutations`. Inventory delegates to their existing intent/record/sequence validators. It reports incomplete staging, pending transactions, writer locks, unknown metadata and retained recovery/archive directories. It neither repairs nor deletes them. Unsupported or malformed records fail closed. Production run/page locks and recovery routines remain intact.

The existing `SafeTransactionMetadataStore` provides synchronized exclusive staging, immutable prepared records, exact inode/device/hash evidence, native exclusive publication/exchange and crash classification. Native SafeFilesystem remains the namespace mutation authority. Its durability failures and ambiguous states are not promoted to success.

No new manifest version is needed: tests demonstrate that the only candidate B1 metadata change—retiring recognized legacy conflict metadata—fits the existing strict V1 representation while preserving all other metadata. B1 therefore prototypes a versioned V1-to-V1 transition; it does not introduce the historical R02 logical V2 sketch.

## Changed files

| Path | Purpose |
| --- | --- |
| `code/packages/storage/src/migration-foundation.cjs` | Isolated read-only inventory, metadata transition/restore prototype and durable synthetic cleanup state machine. No runtime imports. |
| `code/packages/storage/src/safe-page-commit.cjs` | Export existing removal-candidate snapshot validator for reuse; its implementation and callers are unchanged. |
| `code/packages/storage/src/safe-transaction-metadata.cjs` | Optional validated exact manifest bytes, needed to restore noncanonical legacy JSON whitespace byte-for-byte. Existing callers retain normal serialization. |
| `tests/engine/migration-foundation.test.cjs` | 34 native-backed synthetic acceptance tests. |
| `tests/helpers/r04b1-restore-demo.cjs` | Standalone restore demonstration independent of test-runner fixtures. |
| `docs/implementation/r04b1-migration-foundation-report.md` | Design, validation, limitations and commit evidence. |

## Inventory and migration design

Inventory reports project/page/ownership identities, owned paths, committed hashes, asset metadata, conflict labels, revision/history markers, active/drift classification, transaction phases and pending-cleanup indicators. It omits page titles, source maps, document bytes and credentials. An absent manifest is `uninitialized` with `writeAuthorized:false`; it never grants overwrite permission over pre-existing files. The whole inventory is deterministic. Project crossing, unsafe paths, symlinks and ambiguous ownership are rejected.

`b2RepairEligible` is a contract fixture for invalid generated bytes on safely owned paths; it is not write authorization. Complete validated Notion retrieval and existing safe transaction checks remain required. Tests change Markdown and a required image independently while preserving the remote revision, and prove the bytes stay untouched in B1. Existing conflict and engine behavior is preserved.

`stage()` first rejects unsafe/incomplete state. Under the existing run lock followed by page lock, it rechecks manifest evidence and durably publishes three immutable metadata objects under `.docnest/b1-synthetic`: exact `legacy-manifest.json`, validated `candidate-manifest.json`, and versioned `transition.json` linking their SHA-256 hashes. Repeated staging verifies existing bytes rather than overwriting colliding files. The prototype removes only `conflict` from candidate page metadata. Registration/settings are not rewritten; page identities, ownership IDs, paths, source maps, asset records, hierarchy, revisions and sync timestamps remain unchanged. Existing transaction history is retained in place rather than copied or retired.

`publish()` validates the transition, snapshot hashes and current manifest, blocks unresolved output transactions and pending cleanup, then delegates to the existing metadata store. Recovery handles before-intent/publication and after-native-mutation interruptions. It never retries an ambiguous native mutation blindly. A repeated operation whose exact destination bytes are already active returns `already_applied`.

`publish({restore:true})` uses the same journaled native publication path with the verified original bytes. This motivated the optional `manifestBytes` argument: bytes must parse to exactly the validated manifest before any directories/staging are created. Unknown, altered or mismatching snapshot bytes cannot be published. No generated Markdown/image bytes are snapshotted or restored. Necessary journal metadata remains unchanged in place; migration is refused when output recovery is pending.

## Pending-removal foundation and B2 handoff

R04A can commit a Full reconciliation marker before coordinator cleanup finishes. The production sequencing risk remains deliberately unactivated in B1: the coordinator and engine are unchanged.

The isolated state machine durably publishes immutable candidate records under `.docnest/b1-synthetic/cleanup/<candidate-sha256>.json`. It reuses the existing removal-candidate validator and verifies complete Full discovery time/generation/root identity plus exact current ownership/path/hash/asset references. Incremental project-state writes cannot overwrite this sidecar. Reconstruction reads pending records and immutable completion acknowledgements; `cleanupStatus()` reports Attention until every candidate is acknowledged. Failed attempts retain the record and active content. Stale generations, changed ownership, malformed evidence, incomplete remote discovery and unsafe paths block replay.

Synthetic callbacks model archive/retirement with stable candidate-hash receipts. An archive-copy receipt alone cannot complete cleanup. A completed-retirement receipt and a current manifest with the entry absent are required before writing the durable completion acknowledgement. The crash fixture stops after an archive-copy receipt but before manifest update; on restart the callback resumes without copying twice, finishes simulated metadata retirement and acknowledges exactly once. False completion receipts leave cleanup pending. B1 callbacks never call production removal/archive flows or delete generated outputs.

B2 must persist validated candidates before advancing Full-success state or attempting cleanup, integrate sidecar reads into the coordinator's latest-result/status projection, and prevent later successful Incremental runs from masking outstanding Attention. It must derive completed-retirement receipts from the native archive/removal journal, recover archive-copy/manifest-update interruptions, recheck current authoritative evidence and ownership on every replay, and preserve archive bytes. This fixture interface is not a production archive implementation. A changed Full generation currently blocks old evidence; B2 must revalidate/re-propose candidates under new complete evidence instead of replaying stale records or blindly forcing Full on every run.

## Validation and review

| Command/check | Result |
| --- | --- |
| `node --test tests/engine/migration-foundation.test.cjs` | 34 passed, zero failed/skipped. |
| `node --test tests/engine/*.test.cjs tests/integration/*.test.cjs` | 755 passed, zero failed/canceled/skipped (67.8 seconds). |
| `npm --prefix code/apps/desktop/renderer run test:run` | 244 passed across 30 files. |
| `npm --prefix code/apps/desktop run build` | Passed: TypeScript `tsc --noEmit` and Vite build, 112 modules. |
| `node tests/helpers/r04b1-restore-demo.cjs` | PASS: byte-exact restore, repeated restart and unchanged generated output. |
| `node --check` on all changed CJS files; `git diff --check` | Passed. |
| Scoped security/changed-path audit | Passed. |

The first full-suite attempt ran before renderer build artifacts existed and failed one existing staging-fixture test with missing `renderer/dist/index.html`; the build dependency was then satisfied. A subsequent 754-test run passed; the final run includes the additional receipt-completion regression and is recorded above.

Renderer dependencies were copied from the existing isolated clone without installing or updating anything. The lockfile matches exactly: SHA-256 `3138f1d38d2cb92531288b60efae2d7f39fb0ed3fa38f6b0e445ba1d765176ea`. Build artifacts and dependencies are ignored and excluded from commits. Native tests compiled and exercised the existing macOS C helper with their existing strict compiler flags.

Coverage includes absent/corrupt/unsupported manifests, unknown fields, malformed assets/hashes, unresolved/keep_local metadata, missing ownership, traversal/reserved paths, normalized collisions, project crossing, symlinked metadata/page parents/optional assets, unowned staging collisions, preserved native journal history, interrupted staging/publication, repeated attempts/restarts, verified rollback, corrupted snapshots, incomplete remote evidence, cleanup failure, successful Incremental state persistence, restart-safe Attention, stale evidence and the copy-before-manifest crash window. Existing R03/R04A, renderer, native safety and integration regressions run in the complete suites.

Self-review traced all mutation paths and corrected premature archive-copy acknowledgement before final validation. No sub-agent review or external approval is claimed. Scoped audit verified the exact changed-file allowlist, no secret/private-key patterns, no network or logging calls in the foundation, no direct output unlink/rename/copy/remove operations there, and zero runtime foundation imports. Protected source paths and dependency manifests/locks have empty diffs. This is a scoped source audit, not a release-wide dependency audit.

## Independent restore procedure and evidence

From the isolated branch, run `node tests/helpers/r04b1-restore-demo.cjs`. It creates its own temporary synthetic V1 mirror, compiles the existing native helper, stages a metadata-only transition, interrupts immediately after native manifest publication, reconstructs and recovers, restores, repeats restore, and checks that generated bytes never changed. It prints only sanitized result flags and hashes, then removes its own fixture.

Observed original and restored manifest SHA-256 were both `fe5853b57e5bb81e183ef54527c141a8ddc177f1f532ac0289bc491d1327e75b`. `byteExactRestore`, `repeatedRestart` and `generatedOutputUnchanged` were all true. The noncanonical original JSON whitespace is preserved.

## Remaining risks and approvals

- No real mirror or account was inspected or migrated. Real-mirror migration still requires separate owner go/no-go; no startup hook or V2 writer is enabled.
- The R04A cleanup/status risk remains in production until B2 integrates this foundation. B1's synthetic tests prove the staged state machine, not production coordinator/archive correctness.
- Metadata restore is supported only when exact expected prior/candidate evidence is active. Intervening sync metadata, corrupt snapshots, uncertain durability and unresolved output journals require review; they never authorize blind rollback.
- The temporary-fixture guard is intentionally restrictive and does not establish that arbitrary caller-provided data is synthetic. Do not copy real mirrors into the lab without separate approval.
- Existing conflict runtime/UI and legacy recovery files remain. No purge/retention policy or local-edit recovery feature was introduced. Confirmed-deletion archive retention and legacy-recovery purge decisions remain owner decisions, with no automatic purge.
- Owner code/integration review is outstanding before later-unit activation. Real-account, removable-volume, GUI and release acceptance remain later work. No R04B2, R05, packaging or release work was started.

## Commits

- Required baseline: `5f1f6503bfd8d357f60f1bbcebe87507535c7bf4`.
- Validated implementation and tests: `0e9b58c550c095f1922def834c02fdc5383b2dcc`.
- This report is committed separately after the implementation; its commit SHA is supplied in the delivery message and branch history, avoiding a self-referential report hash.
- Only `refactor/r04b1-migration-foundation` is pushed. No integration into `main` is performed.
