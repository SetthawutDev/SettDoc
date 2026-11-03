# Lightweight Automatic Sync scheduling

Countdown projection and automatic eligibility now share the runtime's
`getSchedulingState` capability. It reads the atomically published manifest
through the existing bounded, identity-checked read-only filesystem reader.
It validates committed page metadata together with the selected project metadata
and returns coverage dates. No page file is opened for this consistency check.
It does not load page bodies, validate page bundles, reconstruct transactions,
or acquire the project writer lock. Both polling paths use this capability.
Manual mode selection, startup recovery, engine execution, and writes retain
the existing full storage checks. That metadata-reader change left the queue,
intervals, IPC and UI unchanged; the V2 queue/UI changes are documented below.

The manifest remains the sole persisted source of coverage. Every read observes
it again, so automatic/manual commits, restart, and project registration changes
need no separate cache invalidation. Failed operations cannot synthesize success
from their attempt/completion time. Missing committed metadata represents no
successful coverage (as with the existing storage loader). Unreadable/invalid
metadata, unavailable volumes, storage migration/removal, and startup recovery
blocks report unavailable. A concurrent atomic replacement can report transient
unavailability and recover on the next poll. Pause, pending jobs, active writers,
and retry restrictions still come from the existing scheduler/coordinator.

## Offline performance verification

`node --test tests/engine/scheduling-metadata.test.cjs` creates three disposable
projects, each with five native-committed unchanged synthetic Markdown pages.
It instruments native adapter calls and measures Node CPU separately from wall
time. No credentials, Notion requests, QA application, or real mirrors are used.

Final isolated run (milliseconds; CPU excludes helper processes):

| Operation | Reads | Elapsed | Node CPU user + system | Native calls |
|---|---:|---:|---:|---:|
| Full storage load, one project | 1 | 262.23 | 61.15 | 226 |
| Metadata, one project | 1 | 4.33 | 2.28 | 2 |
| Repeated full load, one project | 20 | 5262.11 | 1285.44 | 4520 |
| Repeated metadata, one project | 20 | 52.88 | 16.72 | 40 |
| Full load, three projects | 10 rounds | 2799.80 | 1831.32 | 6780 |
| Metadata, three projects | 10 rounds | 35.46 | 31.35 | 60 |

The owner's earlier five-page investigation measured 366–386 ms, 108–116 ms
Node CPU, and 301 launches per enabled read; paused reads were about 0.2 ms.
Its exact harness was not available here. The table is a new paired five-page
fixture, not an exact reproduction of that earlier transaction history.
Counts demonstrate constant manifest inspection rather than per-page helpers.
Timing varies with load; concurrent safety tests should not be used for timing
comparisons. Idle eligibility is tested with 3 metadata reads per evaluation,
and 20 countdowns with 60 reads for three projects; paused countdowns make none.
The existing one-minute automatic evaluation timer remains unchanged.

## Limits and QA still required

Each read still parses the manifest and validates page metadata plus selected project metadata;
large manifests can therefore cost more. There are two native inspections per
project read, plus settings/path checks. This is not a zero-I/O implementation.
Startup and actual synchronization intentionally retain expensive safety work.
A project blocked by startup recovery remains unavailable to schedule polling;
a real operation must re-establish recovery safety.

Manual QA has not been performed. In the owner's running QA application verify
countdowns through successful manual/automatic runs, failure/cancellation,
pause/resume, project add/remove, restart, and volume disconnect/reconnect.
Measure idle application CPU and helper activity with one and three projects.
These measurements do not establish that the owner's CPU spike is fully fixed.

## Automated validation

- Full engine gate: `node --test tests/engine/*.test.cjs`: 1,050 passed.
- Focused storage/runtime/scheduler/coordinator gate: 132 passed.
- Final coordinator/schedule tests: 56 passed, including the added lightweight
  polling/eligibility test.
- Final native scheduling benchmark and startup guard: 2 passed.
- `git diff --check`: passed.

Existing child-page, renderer, and backend run-state edits were left untouched.
No commit, branch operation, QA restart, or Notion mutation was performed.

## Manifest validation correction

The original lightweight reader incorrectly passed `pages: []` while retaining
nonempty project content metadata. The existing manifest validator correctly
rejected that inconsistent projection. The correction passes `manifest.pages`
to the same validator; it neither weakens validation nor reads page files.
The synthetic fixture now saves five content entries matching its five committed
pages. Before the correction this realistic fixture fails with `INVALID_MANIFEST`.
It now verifies navbar snapshot availability, automatic eligibility, recovery on
a later timer tick after invalid metadata is repaired, manual completion, and
scheduler/storage restart with existing committed coverage.

Isolated corrected-fixture measurements (Node CPU excludes helpers):

| Operation | Elapsed ms | Node CPU ms | Native calls |
|---|---:|---:|---:|
| Full load once | 260.85 | 60.15 | 226 |
| Corrected metadata once | 4.82 | 2.38 | 2 |
| Full load 20 times | 5247.20 | 1276.88 | 4520 |
| Corrected metadata 20 times | 53.01 | 17.31 | 40 |
| Full load, three projects, ten rounds | 2731.08 | 1770.36 | 6780 |
| Corrected metadata, three projects, ten rounds | 35.34 | 31.67 | 60 |

Before correction, realistic metadata could not produce a successful scheduling
read. The earlier empty-content fixture measured 4.33 ms once, 52.88 ms for 20
reads, and 35.46 ms for ten three-project rounds, with the same helper counts.
Those differing fixtures are not a controlled timing comparison; unchanged helper
counts and absence of page-file validation demonstrate retained lightweight I/O.
Scheduler startup retry/health improvements remain separate. Manual QA is pending.

Correction verification: the full engine/storage gate passed 1,051 tests; focused
scheduler/coordinator integration passed 95 tests; the final native metadata and
startup-guard file passed 2 tests; navbar component/integration tests passed 29.
The realistic fixture failed before the correction and passed afterward.
`git diff --check` passed. No QA application restart or manual QA was performed.
Only the storage reader, its native scheduling test fixture, and this report were
changed for the correction. Concurrent work and scheduler startup behavior were
left unchanged.

## V2 shared queue and individual project countdowns

The desktop coordinator now submits explicit manual modes, routine manual mode
selection, retries, and automatic work to the existing scheduler. Desktop
execution is limited to one operation across all projects. Manual jobs take
priority with the existing three-start burst limit, after which waiting automatic
work gets a turn. Running work is never preempted by a new request.

Automatic deduplication compares only automatic work for the same project and
mode. A running or waiting manual job does not consume automatic work. Manual
Full no longer removes smaller waiting automatic jobs or upgrades an automatic
job into a manual one. Even a successful manual Full leaves already queued
Automatic Incremental eligible to run. Explicit manual modes pass through unchanged;
routine Auto mode selection alone reads full committed state when it executes.
The Sync Engine retains its existing bootstrap and storage safety decisions.

The queue returns each manual caller its own completion. Cancellation of an
active run leaves waiting work intact. Removal explicitly cancels that project's
waiting requests; storage changes and shutdown cancel all waiting requests and
drain active work through existing barriers. Requests still being admitted are
included in the idle barrier so they cannot escape cancellation or shutdown.
Queue state remains transient: restart rebuilds automatic eligibility from valid
committed storage, without replaying unfinished manual requests or inventing
successful coverage. Existing pause filtering and automatic retry restrictions
remain unchanged. Failures release the queue for unrelated projects.

The existing schedule snapshot now also projects per-project status, running
source/mode, next mode and deadline. This is a read-only projection of the same
scheduler, retry map and lightweight committed manifest metadata, not another
schedule cache. Legacy aggregate fields remain for compatibility; the navbar no
longer renders their deadlines or per-mode rows. It retains global enabled/paused
status, overall activity and the existing global pause switch.

Dashboard uses one shared schedule poll for the navbar and all cards. Cards show
only the next operation, Waiting, Due, Paused, Unavailable, or the executing
manual/automatic mode. Scheduled countdowns tick locally from Date.now(); the
one-second display tick performs no IPC or filesystem reads. The existing
five-second metadata polling and one-minute automatic evaluation remain.
Live project activity hides stale countdown text immediately while the schedule
refresh resolves. Existing outcome/error and recovery information stays visible.

Validation for this change includes real scheduler/coordinator integration with
native committed page/manifest fixtures, exact modes and bounded priority,
automatic overlap and deduplication, project isolation, failure/cancellation,
retry eligibility, pending-request shutdown and restart. A real runtime/Sync
Engine fixture also verifies Automatic Incremental executes after a successful
Manual Full and survives reconstruction through committed metadata. The
lightweight manifest reader and concurrent child discovery are unchanged.

Manual admission retains its prior runtime preflight: a disconnected automatic
scheduler does not prevent a registered manual request from reaching the runtime
and receiving the existing credential/availability error. Automatic discovery
still requires a connected configuration. Missing manual projects retain the
`PROJECT_NOT_FOUND` error code.

V2 verification: renderer full suite 560 passed; typecheck and production build
passed; focused native committed queue tests 3 passed; real engine overlap and
restart case passed; lifecycle/storage-change/removal integration 52 passed;
queue/coordinator/schedule gate 96 passed. Surface/reference validation and
`git diff --check` passed. Manual visual QA and idle app CPU measurement were
not performed. Existing uncommitted work was preserved; no commit, branch switch,
push, merge, rebase, application restart, or Notion mutation was performed.

Final full backend gate (`node --test --test-concurrency=4 tests/engine/*.test.cjs
tests/integration/*.test.cjs`): 1,476 passed, 10 skipped, 0 failed.
