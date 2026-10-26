# R05 Delete Managed Files — profiling and optimization

Branch: `refactor/r05-ui-simplification`; HEAD remains `c64cca5`. This fix is uncommitted. Earlier QA-launch and renderer-status changes in this worktree were preserved.

## Result

The real `removeProjectDeleteManaged` IPC operation on a disposable **60-page mirror**, with one 64 KiB asset per page and retained completed native transaction journals, improved from **186.835 seconds to 25.771 seconds**: **7.25× faster / 86.2% lower latency**. A separate initial baseline measured **187.345 seconds**.

Fixture preparation, native-helper compilation, assertions, and teardown are excluded from these timings. Removal includes the actual IPC handler, coordinator quiescence/pause/removal barrier, runtime/storage cleanup, project unregistration and latest-run persistence. There was no active synchronization, matching the reported post-sync scenario.

The synthetic completed-sync fixture is assembled from real native-committed page/asset bundles: each bundle is committed independently, then its unchanged files and completed journals are merged into the disposable mirror, with a valid combined manifest. This avoids timing or optimizing fixture synchronization itself. It is an offline benchmark, not live Notion or GUI QA. All fixture state is created under new system temporary directories; real user mirrors and credentials are never used. Credential/network adapters reject access.

## Bottleneck and measurements

For each page, `SafeManagedMutationCommitter.commit` recovered the entire growing journal history again. Manifest finalization also reconstructed all manifest transactions twice just to locate its own transaction. Repeated completed-journal validation produced quadratic inspection work.

Accumulated native inspection time was **174.119 s before / 20.613 s after**. Hashing was **0.102 s / 0.029 s**, over **141.877 MB / 62.486 MB** respectively; it was not the main bottleneck. Node file/directory sync calls took **4.280 s / 4.247 s** in total. Their counts are unchanged.

Runtime cleanup accounted for **186.819 s / 25.751 s**; the remaining IPC/coordinator/registry overhead was only about **17–20 ms**. The coordinator was not the bottleneck.

| Measured calls | Before | After |
| --- | ---: | ---: |
| `native.inspect` | 159,379 | 18,806 |
| `observe.journal` | 64,440 | 3,720 |
| `metadata.reconstruct` | 183 | 3 |
| `managed.recover` | 62 | 2 |
| `observe.manifest` | 661 | 661 |
| `hash.sha256` | 66,121 | 5,401 |
| `fs.open` | 67,388 | 6,668 |
| `fs.readdir` | 18,485 | 306 |
| `handle.readFile` | 65,341 | 4,621 |
| `metadata.writeExclusiveSynced` | 660 | 660 |
| `handle.sync.file` | 664 | 664 |
| `handle.sync.directory` | 1,381 | 1,381 |
| `native.move-exclusive` | 120 | 120 |
| `native.exchange` | 60 | 60 |
| `native.publish-exclusive` | 600 | 600 |

Method timings are inclusive and must not be added together. Measurements count Node filesystem calls and native-helper requests; native internal syscalls are not traced separately. Both runs use the same native helper source and instrumentation on this Mac. Wall times will vary with page/assets/history sizes and host load.

## Small production change

Only `code/packages/storage/src/safe-managed-mutation.cjs` changes production behavior:

- The existing locked cleanup loop performs full recovery before starting, then calls a private commit continuation for each page. The public `commit` path still performs full recovery for other callers.
- The cleanup-only manifest lookup inspects its transaction directory and validates **every record in that transaction's sequence** using the existing reader, rather than reconstructing unrelated completed histories.
- Every page still gets fresh manifest observations and file hashes/identity checks. Every checked native move, transaction record, manifest publication, file sync and directory sync remains in place. Ambiguous outcomes abort cleanup; retries restart with full recovery.

`SafePageCommitter.cleanupProject` retains its outer recovery and existing sync-run/project locks. Removal IPC, runtime/coordinator barriers, cancellation/draining, unregister-after-success behavior, ordinary sync/relocation/reconciliation, journal format, atomicity and durability code are unchanged. No queue, persisted cache, bulk transaction or parallel-removal architecture was added.

## Changed files and verification

- `code/packages/storage/src/safe-managed-mutation.cjs`: cleanup-scoped repeated-work removal.
- `tests/performance/r05-delete-managed-files.cjs`: reproducible disposable native IPC benchmark and operation counters.
- `tests/integration/desktop-removal-performance.test.cjs`: bounded whole-history scans, retained durability publications, checked moves and unmanaged-file preservation through the actual IPC/coordinator path. Operation-count bounds are used instead of flaky wall-clock assertions.
- `tests/engine/project-cleanup.test.cjs`: later-page local edits, second-page crash/restart, corrupt pre-existing history, corrupt current manifest record chains, and same-byte source replacement after preflight.
- This report.

| Command | Result |
| --- | --- |
| `node tests/performance/r05-delete-managed-files.cjs 60 /tmp/docnest-removal-before-final.json` | Baseline 186.835 s; removal/unregistration and unmanaged-file checks passed. |
| `node tests/performance/r05-delete-managed-files.cjs 60 /tmp/docnest-removal-after.json` | Optimized 25.771 s; same checks passed. |
| `node --test tests/engine/project-cleanup.test.cjs tests/engine/safe-managed-removal.test.cjs tests/engine/safe-transaction-metadata.test.cjs tests/integration/desktop-project-removal.test.cjs tests/integration/desktop-removal-performance.test.cjs` | **71 passed**, zero failed/skipped. |
| `node --test tests/engine/*.test.cjs tests/integration/*.test.cjs` | **822 passed**, zero failed/canceled/skipped; 162.3 s. |
| `git diff --check` | Passed. |

No real user mirror was read or modified, and no application sync was requested. The currently running app was not restarted; it needs a restart to load changed backend modules. Each normal `start:qa` launch creates a fresh QA profile. Remaining removal cost is largely protected per-page publication/inspection and durability work; the result is not an instantaneous deletion guarantee.
