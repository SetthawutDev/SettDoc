# R04B2 — Runtime Storage Integration

Date: 26 October 2026. Status: implemented in an isolated macOS clone; automated validation recorded below. No real user mirror was inspected/migrated, app installed, release produced, main merged, or R05 work started. Engineering/owner review and separate real-mirror go/no-go remain required.

## Authority, baseline and branch

Read the complete [R04B2 specification](https://app.notion.com/p/405fce2976e88113ad31c2fd1b8c0060), [B1 specification and owner review](https://app.notion.com/p/405fce2976e88193bc20db5c967e3b8b), [R04B](https://app.notion.com/p/405fce2976e881caa45bcd72ddd450b5), [R01](https://app.notion.com/p/403fce2976e8813e9441eef2ab2ce2e2) and [R02](https://app.notion.com/p/403fce2976e881e4ab5fd5a6d4883b40). The latest Notion-authoritative policy supersedes historical local-conflict preservation text.

The original checkout was on `main`; read its integration and root AGENTS.md instructions. Used the owner's explicit branch exception. Cloned the remote B1 branch into `/tmp/docnest-r04b2-20261026`, verified exact HEAD `59152e33eb6244b63105d434a28ad71d68b47415`, then created `refactor/r04b2-runtime-storage-integration` at that commit. Existing worktrees, branches, uncommitted work, Widget code, unrelated projects and AGENTS.md were left untouched. No merge, rebase, force-push, dependency installation, app packaging command, installation or release occurred. The mandatory integration suite runs its existing staging/native-build fixtures.

## Old and new behavior

| Condition | Previous backend | New desktop runtime |
| --- | --- | --- |
| Owned Markdown/image drift, remote revision unchanged | Fetch could be requested, but local-edit/conflict checks blocked publication. | Existing SHA-256 checks trigger fresh page/assets; the same proven-owned object is atomically repaired from validated Notion output. |
| Both remote and local changed | Interactive conflict/Keep Local behavior. | Successfully retrieved and validated Notion content wins. |
| Correct owned output and unchanged revision | Skip content retrieval. | Same optimization; corrupted assets cannot be reused. |
| Legacy unresolved/keep_local | Interactive resolution remains active. | Sync fails closed with migration required until explicit metadata transition; no conflict prompt or silent startup migration. |
| Replaced/missing inode, symlink, hard link, unmanaged collision, uncertain ownership | Filesystem protections. | Retained and strengthened with journal-bound native identity preconditions; these cases do not authorize overwrite. |
| Full marker advanced, cleanup failed | Later Incremental/latest-result could conceal unfinished cleanup. | Durable intent precedes the marker; native archive/manifest evidence determines completion; pending work remains Attention through restart and Incremental. |

Desktop `createSyncRuntime` opts into `SyncProjectStorage.notionAuthoritative` by default. Other V1 callers retain compatibility unless explicitly opted in. Three legacy integration fixtures explicitly select the V1 backend to continue verifying the retained UI/IPC implementation until R05. Default runtime snapshots return no actionable conflict, and legacy mutation commands return unavailable. Public renderer/IPC contracts and the existing screen remain unchanged. No migration method is exposed through startup or IPC.

## Exact changed files

| Path | Reason |
| --- | --- |
| `code/apps/desktop/main/src/sync-runtime.cjs` | Enable the backend policy; expose barrier-tracked cleanup inspection/retry; disable interactive writes under it; reject project-crossing cleanup; make status reads refuse missing roots. |
| `code/apps/desktop/main/src/sync-coordinator.cjs` | Derive public terminal outcome from durable pending state, retry eligible cleanup after successful page work, and overlay Attention during initialization before stale success can be shown. |
| `code/packages/platform-macos/native/docnest-safe-filesystem.c` | Backward-compatible checked mutation arguments binding the expected device/inode/size and single-link identity to native preflight. |
| `code/packages/platform-macos/src/safe-filesystem.cjs` | Optional expected identities on existing native publication/exchange/move methods. |
| `code/packages/platform-macos/src/safe-filesystem-command-executor.cjs` | Strictly allow the checked argument shape for the three existing mutation commands; keep executable binding/no-shell execution. |
| `code/packages/storage/src/runtime-storage-state.cjs` | Production-appropriate evidence adapter: explicit versioned metadata migration/restore, ownership proofs, durable Full cleanup intent and native completion verification. |
| `code/packages/storage/src/safe-page-commit.cjs` | Carry vetted ownership evidence through existing native bundle/relocation/removal entry points; retain collision/path/hash checks and legacy behavior for legacy callers. |
| `code/packages/storage/src/safe-single-page-commit.cjs` | Recognize authoritative bundle transactions, allow hash drift only on the same proven object, enforce native identity preconditions, synchronize directories and discard completed transient captures. |
| `code/packages/storage/src/safe-managed-mutation.cjs` | Native archive-first retirement, exact participant coverage, safe restart/retry and explicit durability failure handling. |
| `code/packages/storage/src/safe-transaction-metadata.cjs` | Reused synchronized immutable publication primitives, file/directory synchronization, single-link checks and descriptor-bound disposal of completed transient transaction captures. |
| `code/packages/storage/src/sync-project-storage.cjs` | Runtime snapshots with ownership/pending evidence, migration-required gate, intent-before-marker persistence and cleanup queries. |
| `code/packages/sync-core/src/sync-engine.cjs` | Fresh validated repair, evidence-aware relocation, no interactive conflict generation under the policy, durable invalidation before newer discovery, and candidate formation before marker publication. |
| `tests/engine/runtime-storage-integration.test.cjs` | Native-backed repair, migration, rollback, archive, stale-evidence, concurrency, cancellation and fault tests. |
| `tests/integration/desktop-runtime-storage-policy.test.cjs` | Actual runtime/coordinator, synthetic GET-only Notion API, persisted latest results, restart, storage/removal barriers and missing-root tests. |
| `tests/integration/desktop-conflicts.test.cjs` | Explicit V1 compatibility selection; retain existing legacy workflow tests. |
| `tests/integration/desktop-project-removal.test.cjs` | Explicit V1 compatibility selection for existing legacy conflict/barrier fixtures. |
| `tests/integration/desktop-storage-change.test.cjs` | Explicit V1 selection for the existing in-flight legacy conflict barrier fixture. |
| `tests/helpers/r04b2-restore-demo.cjs` | Independent synthetic migration interruption/restart/byte-exact restore command. |
| `docs/implementation/r04b2-runtime-storage-integration-report.md` | This report. |

## Reuse and ownership proof

Reused `validateManifest`, source-map validation, `hashManagedFile`, `entryIsActive`, asset candidates/retriever, hierarchy planning, project/run locks, all native transaction sequence validators, `SafeTransactionMetadataStore`, and the native safe filesystem. The manifest remains `{version:1,pages,projects}`. Existing source maps, assets, ownership IDs, settings, hierarchy/revisions, sync history and legacy journals/recovery/archive bytes remain supported. No new manifest schema, watcher, local revision store, merge algorithm or credential mechanism was introduced. B1's synthetic-only class and simulated receipts are never imported by runtime code.

Ownership is established using valid manifest identity/path/hash records plus committed native page/bundle/relocation evidence. Current files must be the known inode/device, regular and singly linked. Size/content drift on that same object is disposable; a newly substituted object is refused, even if the filename matches. The native helper additionally receives expected identities from the transaction journal, closing the earlier JavaScript-preflight-to-helper-inspection gap. Existing no-follow/root containment and post-mutation identity checks remain. Managed-path, normalized case, asset and cross-project collision checks remain.

The explicit legacy importer may bootstrap inode evidence only when a valid owned file still matches its committed SHA-256. Drift with no trustworthy historical object evidence fails closed; it is not guessed from a filename. The approved migration snapshot records that identity for subsequent runtime checks. Routine load never invents this import approval.

## Repair transaction and disposable bytes

```mermaid
flowchart TD
  A[Validated V1 manifest + committed native identity] --> B[Existing SHA-256 drift detection]
  B --> C[Retrieve complete Notion page and required assets]
  C --> D[Verify same owned object; stage and synchronize candidates]
  D --> E[Durable bundle intent]
  E --> F[Native checked atomic publication/exchange]
  F --> G[Verify bundle and synchronize namespace directories]
  G --> H[Native journaled manifest publication]
  H --> I[Prove terminal commit; discard transient displaced bytes]
```

`canReuseAsset` requires the existing bundle to be hash-valid, so Markdown/image drift results in fresh asset retrieval rather than trusting corrupted disk bytes. Complete normalized page identity is checked before conversion; failed/incomplete retrieval or missing asset candidates never authorize replacement. Unchanged valid pages retain the content-download skip. Relocation uses the same inode evidence, validates destinations, and refreshes ownership evidence before the final generated bundle is committed at its new path.

The existing native atomic exchange necessarily holds displaced bytes temporarily while a transaction is unresolved. They are transaction participants, not separate edit versions or user-facing recovery copies. Only new `authoritative_bundle` captures are discarded after verified terminal manifest commit: open the exact private, singly linked capture inode without following links, truncate through its descriptor and synchronize it. Restart repeats this idempotently. No generated output, old legacy capture, recovery record or confirmed-deletion archive is purged. Interrupted/ambiguous transactions retain required evidence and do not report success. Explicit durability failures remain unresolved instead of being promoted to success or discarding their captures.

## Explicit migration and byte-exact restore

`RuntimeStorageState.migrationPlan({storageRoot,projectId})` is read-only and emits metadata/hash/identity evidence. It rejects absent/corrupt/unsupported manifests, unknown metadata, active writers, uncertain ownership, unsafe/symlinked paths, incomplete native/manifest transactions and pending cleanup. It does not contact Notion, log document contents or scan unrelated document directories.

The caller explicitly supplies approval bound to the inspected project, exact manifest SHA-256 and storage-root device/inode. `migrate({storageRoot,projectId,approval})` acquires existing run then page locks, revalidates, and synchronizes immutable `legacy.json`, `candidate.json` and versioned `intent.json` under `.docnest/policy-migrations/<prior-manifest-sha256>/`. The candidate is V1-to-V1, removing only obsolete conflict metadata. Native manifest publication and recovery are reused. All registration/settings and retained transaction metadata remain in place; no Markdown/image bytes are snapshotted.

After an interruption, reconstruct the adapter and repeat the same approved call. To restore before further sync metadata has changed, use `migrate({...input,restore:true})`; it verifies both snapshots and exact current prior/candidate evidence, then republishes original raw bytes through the existing journaled metadata store. Repeated restore is idempotent. If later synchronization, changed ownership, corrupted snapshots or failed durability makes restore unsafe, it refuses rather than rolling back current metadata blindly.

The standalone command `node tests/helpers/r04b2-restore-demo.cjs` creates only its own synthetic temporary mirror, compiles the existing native helper, seeds a native-owned file plus legacy keep_local state, interrupts after manifest mutation, reconstructs, restores byte-for-byte, repeats restore and checks generated bytes never changed during migration. Example observed original/restored SHA-256: `90158f771e98de6065f64afce70df7bc163ca95c607c1ba98cf482f475cd9046`. Both hashes were identical; all result flags were true. The actual hash varies because ownership identities are generated per fixture. This command is not permission to operate on real data.

## Native archive and persistent cleanup ordering

Existing native quarantine is retained transaction evidence, but automatic confirmed removals now use a dedicated protected `.docnest/archive` destination. `authoritative_removal` extends the existing strict native managed-mutation journal without changing its schema/fields or legacy operation semantics. Every page/asset participant must cover exactly the prior owned output. The record stores immutable ownership and Full root/time/generation authority, expected inode/hash evidence and deterministic archive destinations. Archive/source bytes and namespace directories are synchronized. Native exclusive moves retain each owned inode under the archive before the entry is retired; no recursive/unmanaged deletion or automatic purge occurs.

```mermaid
flowchart TD
  A[Durably invalidate older cleanup authority before newer discovery] --> B[Complete successful authoritative Full and page work]
  B --> C[Durably publish immutable pending-cleanup intent]
  C --> D[Journaled publication of Full marker/generation]
  D --> E[Recheck current Full authority and ownership]
  E --> F[Native archive moves with immutable progress records]
  F --> G[Verify retained archives; journaled manifest retirement]
  G --> H[Verify terminal native + manifest journals and current entry absence]
  H --> I[Derive cleanup completion and persist honest latest result]
```

Full candidates are constructed before project-state persistence. Immutable `.docnest/pending-cleanup/<intent-sha256>.json` records are synchronized before the Full marker can advance. Crashing before marker publication leaves durable Attention; a later successful Full can safely re-propose under current evidence. A newer failed/canceled/incomplete discovery first durably invalidates prior deletion authority, so later Incremental runs cannot reuse stale absence evidence. This does not force Full on every normal Sync.

Completion uses no simulated receipt and no independent acknowledgement that can get ahead of reality. It is recomputed from a matching terminal native retirement record, its completed manifest transaction, the actual archive paths/inodes/hashes, and current absence of the managed entry/content record. Crash after archive movement/before manifest update resumes the same transaction and destinations. Crash after retirement/before latest-result save is recognized without archiving twice. Archive corruption remains Attention. A proven-not-applied attempt with no moved participants has no native recovery work; the independent cleanup intent remains pending and fresh evidence is required for a later attempt. Partial native progress is revalidated before continuation.

New Full evidence can supersede an old intent only through positive current presence, or a newly durable absent candidate with matching ownership and verified current/native completion. Changed ownership, paths or stale/incomplete authority are not permission to delete. Incremental skips a pending absent page only while its complete Full authority remains current; otherwise it is protected and requires renewed evidence.

The coordinator retries eligible cleanup only after successful page work, checks durable pending state even after failed runs, and uses existing `partial_success`/failed counts for Attention. Initialization overlays pending Attention before returning a previously persisted successful latest result, including paused projects and failures writing latest-result metadata. Missing registered roots are reported unavailable and are not recreated by cleanup status/startup inspection.

Existing registration/removal/storage/shutdown barriers cover the new runtime operations. Whole-root storage relocation carries relative journals/archive/pending evidence and preserves object identity. Explicit Remove Project cleanup remains a separate policy and cannot masquerade as an automatic archive receipt; retained pending/archive/recovery records are not purged, and unregistering prevents future runtime access to that project.

## Automated validation

Environment: real macOS, isolated clone, native C helper compiled/exercised by backend/integration tests with existing strict compiler flags and architecture fixtures. All data/API responses were synthetic; Notion adapters were GET-only. Renderer dependencies were copied from the B1 isolated clone without installation or lockfile changes. Lockfile SHA-256: `3138f1d38d2cb92531288b60efae2d7f39fb0ed3fa38f6b0e445ba1d765176ea`.

| Command/check | Result |
| --- | --- |
| `node --test tests/engine/*.test.cjs tests/integration/*.test.cjs` | 799 passed; zero failed/canceled/skipped (200.7 seconds). |
| New native-backed B2 tests within that command | 44 passed: 37 engine/storage tests and 7 desktop integration tests. |
| `npm --prefix code/apps/desktop/renderer run test:run` | 244 tests passed across 30 files; zero failures. |
| `npm --prefix code/apps/desktop run build` | Passed: TypeScript `tsc --noEmit`, Vite build, 112 modules. |
| `node tests/helpers/r04b1-restore-demo.cjs` | PASS: unchanged B1 restore contract and byte equality. |
| `node tests/helpers/r04b2-restore-demo.cjs` | PASS: explicit runtime adapter, interrupted publication, repeated restart and byte-exact restore. |
| `node --check` for changed CJS files; `git diff --check` | Passed. |
| Scoped source/security/diff audit | Passed; details below. |

Coverage includes unchanged-revision Markdown/image drift, simultaneous Notion/local changes, content/asset request failures, unchanged-page request counts, new/replaced/missing inodes, symlinks/hard links, native preflight races, unmanaged destinations, migration approval/unknown metadata/active writers, legacy unresolved/keep_local, hash-matching pre-native legacy import, migration/repair/archive interruption checkpoints, exact restore, stale Full/ownership, reappearance and rename/reparent, corrupt archive evidence, explicit native durability failure, concurrent writers, cancellation, Full-intent/marker gap, partial discovery followed by Incremental, actual coordinator restart/latest persistence failure, storage relocation, project removal and missing roots. Existing R03, R04A, B1, native filesystem, scheduler, lifecycle, credential and IPC regressions remain in the complete suites.

Development failures exposed stale-intent resurrection after re-proposal and the need for native identity binding; final regressions cover both. Review additionally added pre-discovery authority invalidation, durability-failure stops, unknown-metadata migration rejection and non-mutating missing-root status inspection. No failed or skipped acceptance test is treated as passed.

## Scoped security and review

Audited the exact 19-path allowlist above, changed CJS syntax and secret/private-key patterns. Verified empty diffs for AGENTS.md/agent rules, shared-contracts, renderer, packaging sources, Widget/unrelated code, scheduler and B1 foundation. No dependency manifests/locks changed. No runtime B1 fixture import, simulated cleanup receipts, startup migration call, filesystem watcher, new content logging, token persistence or Notion write path was added. The new state adapter is filesystem/metadata-only. Native arguments are validated, bound to the existing helper executable and passed without a shell. Checked mutations accept only the existing commands plus a strictly shaped optional identity tuple; legacy callers remain compatible.

The only byte disposal added is descriptor-bound clearing of completed new authoritative transaction captures. It is gated by the private quarantine path, expected device/inode, regular/single-link object and verified terminal commit. Existing recovery, quarantine and archive records are preserved. This is a scoped source audit and deterministic fault-injection review, not a dependency/release-wide audit or an independent external engineering review.

## Remaining risks and owner gates

- No automatic legacy migration exists at startup. The explicit adapter and rollback procedure have been exercised only on synthetic mirrors. A real-project migration/overwrite pilot requires separate owner approval and designated isolated copies before touching actual user projects.
- Desktop Sync uses the new backend on this branch; no build from it was installed or released. Engineering review of native expected-identity arguments, new journal operation labels, capture disposal and pending sequencing remains the owner's Gate B before deployment. Public IPC/shared-contract files did not change.
- Missing/replaced/hard-linked files, uncertain ownership, unknown legacy data, explicit durability failure and ambiguous transactions fail closed. A legacy drifted file without trustworthy inode history cannot be safely imported by filename; it requires review rather than automatic guessing. Failed/ambiguous native transactions may retain transient captured bytes until recovery/review; no successful repair leaves a local-edit version.
- Rollback restores metadata only while exact prior/candidate state is still active. It never restores disposable local edits or rolls back later successful sync history. Generated outputs are intentionally unchanged during migration itself.
- Journal histories and archive/intent records are retained and inspected conservatively. Large-history performance and retention/quota/purge policy are future review concerns; no automatic purge was introduced. Archive/current-ownership corruption remains Attention instead of being silently acknowledged.
- Real Notion API behavior, GUI acceptance, removable-volume/power-loss testing, signing/packaging and release were not performed. Native tests and directory/file synchronization do not constitute a hardware power-loss certification. Existing native durability classifications are retained; explicit failed durability is never upgraded to success.
- R05 UI removal, later real-account/GUI validation and release remain separately gated. No further unit was started.

## Commit and branch status

- Required B1 base: `59152e33eb6244b63105d434a28ad71d68b47415`.
- Native checked-identity prerequisite: `aeb91a35500fd4526ee0c88faee62327b2d71a61`.
- Validated runtime implementation/tests/demo: `97af355be2da98325a360c85037ee3a321b75a9d`.
- This report is committed separately; its SHA is provided in the delivery message and branch history, avoiding a self-referential hash.
- Push scope: only `refactor/r04b2-runtime-storage-integration`; no merge into main or previous refactor branches.
