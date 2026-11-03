# Incremental child-page discovery

Owner-authorized scope: download newly encountered children in the current
Incremental run. No scheduler, navbar, registration, or shared-contract changes.

## Implementation

`NotionReader.readPage()` reports actual raw `child_page` IDs through an optional
`onChildPage` observer only after complete retrieval and normalization. Ordinary
`link_to_page` blocks do not notify the observer. The normalized page format is
unchanged.

`SyncEngine.runExclusive()` checks known-page metadata and caches changed-page
reads before planning output. Unchanged valid pages still require only the
metadata check. An unknown child triggers one existing
`NotionHierarchyDiscovery.discover(rootPageId)` call for the selected project.
The engine validates the complete hierarchy and each observed parent/child
relationship, then adds discovered descendants to the saved hierarchy and work
set. Existing title/parent metadata is retained during Incremental; ordinary
Refresh Hierarchy and Full remain responsible for structural reconciliation.

Paths and local links use the existing final hierarchy planner. Cached reads
are reused by the existing converter, asset operations, and native safe commit
pipeline. The complete scan can include other newly added descendants in the
same selected project. No full scan runs for an unchanged or ordinary edited
page without an unknown actual child.

## Failures and safety

Before discovery, the engine durably revokes earlier removal authority. Failure
to persist that revocation aborts before publication. Incomplete discovery or
unverified membership records a failure and keeps triggering parents' old
content revisions so the next Incremental can retry. Existing files remain
under the existing storage safety policy.

After complete discovery, validated additions remain in the saved hierarchy
even if a child fails metadata retrieval, content retrieval, or publication.
That child stays in the next run's work set independently of its parent's
revision. Cancellation stops publication and cannot produce complete success.
Successful child discovery records complete hierarchy coverage; it neither
advances Full reconciliation nor generates removal candidates. A verified
reappearing page is no longer skipped by an old confirmed-absence snapshot.

## Parent timestamp limitation

The official [Page object documentation](https://developers.notion.com/reference/page)
describes `last_edited_time` as the time the page was updated. The
[Block documentation](https://developers.notion.com/reference/block) distinguishes
child-page blocks from page links. These sources do not explicitly guarantee
that creating a child changes its parent's page timestamp. No live Notion
creation experiment was performed, and no Notion content was modified.

If the parent appears unchanged and its local output remains valid, Incremental
does not fetch its blocks and cannot discover a newly added child. Existing
Refresh Hierarchy remains the fallback, including for pre-fix mirrors whose
parent revision was already saved. Refresh downloads the new child, but an
unchanged parent whose saved content never referenced that child may retain its
old Markdown until a content change; that existing behavior is preserved.
Changes appearing after the discovery
snapshot also remain subject to a later run or Refresh Hierarchy.

## Verification status

Regression tests use synthetic Notion responses with real reader, hierarchy
discovery, path planning, conversion, storage state, and native safe filesystem
operations in disposable temporary directories. They verify actual Markdown
files, local links, IDs, hierarchy persistence, retries, cancellation, and
removal safety. A desktop runtime/coordinator regression covers the same
Full-to-Incremental sequence through mocked HTTP and real native storage.

- `node --test tests/engine/*.test.cjs tests/integration/*.test.cjs`:
  1,478 cases; 1,467 passed, one failed, ten skipped. The sole failure was this
  change's initially overstrict assertion that Refresh rewrites an unchanged
  parent that never recorded the child reference. That assertion was corrected
  to document existing behavior; no implementation change was made for it.
  The ten skips are existing optional actual-packaged-launcher tests.
- Final focused rerun:
  `node --test --test-name-pattern='unchanged-parent|verified reappearance|failure to revoke|no longer verifiable|Full then Incremental' tests/engine/incremental-child-pages.test.cjs`:
  five selected tests passed, zero failed, nine unselected tests skipped.
  This rerun includes the corrected assertion and the final guard that only
  validated successful discovery may override an old absence snapshot. Across
  the gate and rerun, all fourteen child-page regression cases passed.
- All fourteen tests in `tests/integration/desktop-runtime-storage-policy.test.cjs`
  passed, including the new real desktop runtime/native storage regression.
- `npm --prefix code/apps/desktop run build`, source `node --check`, and
  `git diff --check`: passed. Existing uncommitted renderer work was preserved.

The isolated QA Electron process launched and reported a verified temporary
profile. Computer Use access to Electron was rejected, preventing visual
inspection. The empty QA profile had no Notion connection or projects; live
application sync acceptance remains pending.

## Changed files

- `code/packages/sync-core/src/notion-reader.cjs`
- `code/packages/sync-core/src/sync-engine.cjs`
- `tests/engine/incremental-child-pages.test.cjs`
- `tests/engine/notion-reader.test.cjs`
- `tests/integration/desktop-runtime-storage-policy.test.cjs`
- `agents/backend/backend-run-state.yaml`
- `docs/implementation/incremental-child-pages.md`
