# V1.0.1 Incremental stale-manifest correction

Implementation is owner-authorized on `stabilization/docnest-v2`. No packaging,
release, commit, branch change, or publication is part of this task.

## Cause and correction

Incremental selected the union of managed manifest IDs and saved hierarchy IDs
in both its metadata pre-read and final page-processing phases. Refresh could
successfully save a three-page hierarchy while preserving four managed entries.
The next Incremental therefore requested the same historical fourth page again.
The reported historical ID remains a candidate for the original failure; the
original HTTP error was not retained and cannot be reconstructed by this fix.

`code/packages/sync-core/src/sync-engine.cjs` now shares one Incremental ID
selection function between both phases. A saved hierarchy may exclude historical
IDs only when its project and root match the request, its latest discovery marker
is explicitly complete, its completion timestamp is canonical and not in the
future, and its nonempty tree validates with the expected unique root. Missing
or incomplete evidence retains the conservative manifest/hierarchy union.
Structurally invalid manifest trees fail safely through existing validation.
A prior successful timestamp does not override a newer incomplete marker.

There is no arbitrary age expiry: this is the last verified membership snapshot,
not a promise that Notion has not changed since discovery. Refresh is still the
explicit way to update ordinary membership and structural changes.

Historical entries, content metadata, and files remain managed and intact.
Incremental still produces no removal candidates. Full remains the only mode
that can confirm removals under the existing complete-reconciliation safeguards.
No automatic Full or new reconciliation system was added.

Dynamic child discovery still checks changed pages for actual child-page IDs,
validates discovery, expands the worklist, and downloads new descendants in the
same run. Existing limitations remain: an unchanged parent revision can defer
child discovery until Refresh; ordinary parent/title moves use Refresh. A
same-title replacement with a new ID cannot overwrite the old page's managed
path. If that collision makes Refresh unsuccessful, its incomplete marker
preserves the conservative fallback rather than asserting new authority.

## Diagnostic retention

`api-failure-evidence.cjs` copies only numeric HTTP failure statuses and a finite
allowlist of Notion API error codes. `notion-reader.cjs` preserves these through
classification and incomplete-read wrapping; `notion-hierarchy-discovery.cjs`
and the engine preserve them in sanitized failures. Archived/trashed responses
are inaccessible reads, never proof authorizing local deletion. No HTTP status
or API code is invented for such responses or other inferred causes.

`sync-diagnostic-repository.cjs` uses existing atomic application-state storage
for `sync-diagnostics.json` beside `latest-runs.json`. `LatestRunRepository.set()`
continues replacing the normal latest result and also appends safe diagnostic
fields: project ID, optional page ID, mode, stage, completion timestamp, and
optional confirmed HTTP status/API code. History is capped at 100 entries across
all projects. Identifiers are bounded, stages/codes are allowlisted, and messages,
stacks, raw bodies, tokens, headers, and page content are not copied. Success does
not erase history. The history is never consulted for current Attention/status.
An unavailable HTTP field stays absent, distinguishing missing evidence from a
confirmed response. Diagnostic timestamps are terminal-run completion times.

The existing app-state filesystem error behavior applies: persistence can fail
on unavailable storage; the latest result is written before diagnostic append.
Diagnostics are internal app-state files with no new UI or IPC contract.

## Verification

Tests use mocked Notion requests and disposable temporary directories only.
Focused suites cover the original repeated sequence and byte/manifest preservation,
missing/incomplete/invalid/future metadata, identity mismatches, invalid trees,
child discovery, internal/external moves, recreated titles, 403/404/503,
archived/trashed responses, incomplete discovery, bounded sanitized history,
restart retention, and successful current status after a failed historical run.

Final validation:

| Check | Result |
| --- | --- |
| Focused sync, storage/manifest, reader/discovery, classification, scheduler, shared queue | 178 passed, 0 failed |
| Additional membership safety | 10 passed, 0 failed |
| Diagnostic storage/classification | 3 passed, 0 failed |
| Classification including coordinator history/status regression | 18 passed, 0 failed |
| Full backend: `node --test tests/engine/*.test.cjs tests/integration/*.test.cjs` | 1,558 passed, 0 failed, 10 skipped; 1,568 total |
| Full renderer: `npm run test:run` | 583 passed, 0 failed; 53 files |
| TypeScript: renderer `npm run typecheck` | Passed |
| Production build: desktop `npm run build` | Passed; TypeScript and Vite, 121 modules |
| `git diff --check` | Passed |

The ten skips are existing actual-packaged-launcher tests requiring packaged-app
prerequisites. No release/package validation or live private Notion verification
is claimed. The full backend gate includes existing update-checker, scheduler,
queue, storage, and runtime integration tests. Renderer update tests also passed.

Initial new in-memory fixtures lacked the asset-retriever and exclusive-run
adapters and used the wrong planner path property; these fixture errors were
corrected, then all ten membership cases passed. A same-title replacement
assertion initially expected historical exclusion despite a failed Refresh;
it was corrected to verify the required incomplete-marker fallback and local
preservation. Its focused rerun and the final full backend gate both passed.
There are no unresolved automated test failures.

## Safe reproduction and manual checks

Run the synthetic original-regression fixture from the repository root:

```sh
node --test --test-name-pattern='verified A/B/C membership' tests/engine/incremental-child-pages.test.cjs
node --test tests/engine/incremental-membership.test.cjs tests/engine/sync-diagnostics.test.cjs
```

For a manual walkthrough using a disposable mocked project, seed A/B/C/D with
Full, save D's Markdown bytes and manifest entry, then change only the mock
hierarchy to A/B/C and make D inaccessible in the mock API. Run Refresh,
Incremental, Refresh, Incremental. Inspect the mock request trace: no D requests
after the first successful Refresh. Compare D's bytes and entry: both remain
unchanged, and Incremental removal candidates remain empty. Add a new child to
a changed mock parent and verify its Markdown appears in that Incremental.

Inject a mocked 403/404 for a current member, then restore access and Refresh.
Check `sync-diagnostics.json` in the disposable app-state directory for the
sanitized status/code and check the latest result is successful. Repeat failures
past 100 entries and confirm the cap. Do not point the fixture at a real mirror,
change production Notion content, or reset an application profile.
