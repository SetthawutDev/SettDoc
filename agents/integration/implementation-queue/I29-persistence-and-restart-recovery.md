# I29 — Persistence and Restart Recovery

## Preflight

Before editing:

```bash
git status
git branch --show-current
git pull --ff-only origin main
```

Confirm:

- I28 is complete.
- branch is `main`.
- working tree is clean.
- I27 lifecycle and I28 appearance validation remain green.

Read:

```text
AGENTS.md
agents/integration/AGENTS.md
agents/integration/implementation-queue/I24-storage-location-and-coordination.md
agents/integration/implementation-queue/I26-full-core-system-testing.md
```

I29 was prepared before I27 and I28 executed.

Therefore:

```text
current code after I27/I28
> implementation assumptions in this prompt
```

Inspect the current:

- application startup sequence;
- sync coordinator;
- sync runtime;
- SettingsRepository;
- project removal flow;
- storage-change service;
- SafeFilesystem transaction recovery;
- Dashboard / Project Details / Detailed Progress latest-run contracts.

If implementation requires changing an established user-facing product rule:

```text
NEEDS_REVIEW
```

---

# Goal

Make DocNest restart-safe at the application-state level.

After a normal restart or recoverable interruption, DocNest must preserve:

```text
configuration
project pause state
global pause state
latest completed sync result
retry mode
conflict/ownership state
safe filesystem transaction state
storage-migration safety barriers
```

while never pretending that an interrupted operation completed successfully.

---

# 1. Persist exactly one latest run per project

Current coordinator state uses an in-memory:

```text
latestRuns
```

map.

Persist the latest terminal synchronization result for each registered project.

Persist **only the latest result**.

Do not create:

- run history;
- history browser;
- log database;
- analytics;
- event journal for every sync.

Required model:

```text
project
→ zero or one latest terminal run
```

---

# 2. Safe persisted latest-run schema

Use a small app-owned repository under the application state directory.

Do not store latest-run metadata in user mirror Markdown or normal project files.

Persist only fields needed by existing product behavior, such as:

```text
project identity
mode
outcome
startedAt
completedAt
safe numeric summary/count information
```

Valid modes remain exactly:

```text
incremental
refresh_hierarchy
full
```

Valid internal terminal outcomes remain the existing supported outcomes, including:

```text
success
partial_success
failed
canceled
```

Preserve the existing renderer mapping.

Do not persist:

- raw Error objects;
- stack traces;
- Notion page contents;
- credentials;
- authorization headers;
- filesystem evidence;
- arbitrary engine return objects;
- removal candidates;
- private document data.

Use a versioned strict schema.

Reject unknown or malformed fields rather than silently interpreting them.

---

# 3. Atomic latest-run persistence

Use safe replacement semantics similar to the existing SettingsRepository:

```text
construct next state
→ write private temporary file
→ validate staged state
→ flush/close
→ atomic replacement
```

Use restrictive file permissions where supported.

Concurrent project completions must not lose each other's latest results.

Serialize app-state mutations or otherwise guarantee equivalent correctness.

A partial write or crash must not leave valid previous persisted state replaced by malformed content.

---

# 4. Load latest runs on startup

Before production UI depends on sync snapshots, restore persisted latest results for currently registered projects.

After restart:

```text
Dashboard
Project Details
Detailed Progress
```

must continue to show the previous valid latest result rather than reverting to:

```text
Not synced yet
```

when a valid persisted result exists.

Do not fabricate history for projects that have no persisted latest result.

Existing installations without the new state file should safely behave as:

```text
latestRun = none
```

until a new terminal sync occurs.

Do not infer missing counts/modes from unrelated manifest timestamps.

---

# 5. Retry survives restart

Current Retry depends on the previous run mode.

After restart:

```text
previous failed/canceled Incremental
→ Retry uses Incremental

previous failed/canceled Refresh Hierarchy
→ Retry uses Refresh Hierarchy

previous failed/canceled Full
→ Retry uses Full
```

Use the persisted latest-run record.

Do not invent a retry mode when no valid prior mode exists.

Existing duplicate-run and safety barriers still apply.

---

# 6. Persistence timing

When a synchronization reaches a terminal result:

```text
success
partial success
failed
canceled
```

update the in-memory latest state and persist the safe latest-run record.

Do not persist:

```text
queued
syncing
canceling
progress percentage
temporary current stage
```

as a resumable run.

Those are process-local current-operation states.

A hard process interruption must not create a fake terminal outcome.

---

# 7. Hard-crash semantics

If DocNest terminates unexpectedly during synchronization:

```text
previous durable latest result
→ remains latest durable result
```

The interrupted in-memory run must not automatically become:

```text
Success
Failed
Canceled
```

unless a terminal result was actually reached and durably recorded.

On restart:

```text
active run = none
progress = none
```

Then the scheduler evaluates future work from the existing committed storage state.

Do not resume an old JavaScript promise/job as though the process never stopped.

---

# 8. Project removal cleans latest-run state

After successful project unregister:

```text
latest-run record for that project
→ removed
```

Both:

```text
Keep Local Files
Delete Managed Files
```

must follow this rule.

Do not clear the persisted latest result before project unregister succeeds.

If unregister fails:

```text
project remains configured
latest-run state remains
```

This cleanup must not change project-removal filesystem safety.

---

# 9. Storage relocation preserves latest-run state

Latest-run metadata belongs to the application/project identity, not to the current mirror path.

Therefore:

```text
Move Existing Mirrors
→ retain latest run

Create Fresh Mirrors
→ retain previous latest run until a later Full sync replaces it
```

A later Full sync may naturally become the new latest result.

Do not copy latest-run metadata into mirror folders.

---

# 10. Startup local transaction recovery

Existing storage loading already invokes SafeFilesystem transaction recovery.

Strengthen startup behavior so recoverable local transactions are handled before new automatic writes are allowed against that project.

For configured projects with available local storage:

```text
app startup
→ recover existing local transaction metadata
→ establish committed storage state
→ then permit new automatic work
```

This recovery must:

- require no Notion network access;
- require no credential access;
- not create a new synchronization;
- not overwrite unrelated local content;
- preserve existing conflict semantics;
- reuse SafeFilesystem recovery.

Pause does not disable recovery of an already-started filesystem transaction.

A paused project may remain paused after recovery.

---

# 11. Recovery isolation

A recoverable problem in one project must not unnecessarily corrupt or erase state for another project.

For example:

```text
Project A storage unavailable
Project B healthy
```

must not cause Project B's persisted latest result to disappear.

Do not silently clear transaction metadata merely to allow startup.

If safe recovery cannot establish the required state:

```text
do not begin a new writer against that project
```

Use existing safe storage/attention behavior where possible.

If new user-facing product behavior would be required:

```text
NEEDS_REVIEW
```

---

# 12. Make storage-migration recovery durable

I24 currently has an in-process `recoveryRequired` safety condition.

That condition must survive application restart.

A restart must never convert:

```text
Storage Recovery Required
```

into:

```text
normal writable storage
```

simply because process memory was lost.

Implement a small durable storage-migration recovery record in the application state directory.

---

# 13. Durable migration intent

For **Move Existing Mirrors**, before the first project directory can be moved, persist enough non-secret evidence to recover safely.

At minimum record:

```text
schema version
operation type
original main folder
candidate destination
affected project identities / relative mirror folders
verified source filesystem identities needed for recovery
migration phase
```

Do not persist:

- file contents;
- credentials;
- document contents;
- arbitrary directory listings.

Persist the intent **before the first destructive/exclusive move**.

Use atomic app-state writes.

---

# 14. Storage migration restart recovery

On startup, if an unfinished Move Existing Mirrors record exists, resolve it before releasing storage writers.

The configured `mainFolder` is authoritative evidence of whether configuration commit completed.

## Configuration still points to original root

Interpret this as an uncommitted migration.

For each recorded project directory:

```text
already safely at original location
→ leave it

proven recorded directory at candidate destination
AND original path safely absent
→ move it back using SafeFilesystem exclusive move

unknown / conflicting / unrelated identity
→ do not overwrite
→ recovery remains required
```

Never merge directories.

Never overwrite an occupied source path.

Never use ordinary unsafe recursive replacement.

## Configuration points to destination

Interpret this as a migration whose configuration commit completed.

Verify the expected moved project directories safely exist at the committed destination.

If the state is consistent:

```text
clear migration recovery record
→ allow writers
```

If not safely provable:

```text
retain recovery-required state
→ block writers
```

Do not silently switch `mainFolder` back after configuration has committed.

---

# 15. Crash windows to handle

Test at least these Move Existing Mirrors interruptions:

```text
intent persisted
→ crash before first move

first project moved
→ crash

some projects moved
→ crash

all projects moved
→ crash before settings commit

settings committed
→ crash before journal cleanup
```

Each restart must either:

```text
recover to one coherent safe state
```

or:

```text
remain durably blocked as recovery required
```

Never leave DocNest free to write to two competing mirror pools.

---

# 16. Durable recovery-required gate

If safe rollback/reconciliation cannot be proven:

```text
storage recovery required
→ persists across restart
→ synchronization writers remain blocked
```

The existing Change Storage recovery state should be reconstructed when possible so the user is not told the operation simply disappeared.

Do not clear the gate merely because:

- the app restarted;
- the window closed;
- the scheduler restarted;
- the user canceled a dialog.

Only clear it when the migration state has been safely reconciled.

Do not invent a destructive automatic repair option.

---

# 17. Create Fresh Mirrors restart semantics

Do not overcomplicate Create Fresh Mirrors.

Its established ordering is:

```text
old mirrors remain untouched
→ configuration commits to new main folder
→ Full sync starts later
```

A crash:

### Before configuration commit

```text
old mainFolder remains authoritative
```

### After configuration commit but before Full sync

```text
new mainFolder remains authoritative
→ old mirrors remain untouched
→ scheduler may perform required future work
```

Do not roll back a successfully committed Create Fresh operation merely because the process ended before its later Full sync.

Do not require a Move-style filesystem journal when no existing mirror directory is being moved.

---

# 18. Corrupt app-state metadata

Latest-run persistence and migration recovery metadata are application-owned state, not user documents.

Malformed state must never cause unsafe filesystem guesses.

For malformed latest-run metadata:

```text
do not fabricate a latest result
do not modify mirror contents
```

For malformed/incomplete storage-migration recovery metadata where safety cannot be proven:

```text
fail closed
→ do not enable mirror writers based on guessed state
```

Do not expose raw JSON or internal metadata to the renderer.

---

# 19. Preserve current product semantics

Do not change:

- sync algorithms;
- scheduler intervals;
- Pause semantics;
- Cancel semantics;
- conflict decisions;
- SafeFilesystem ownership rules;
- managed-removal rules;
- Add Project behavior;
- I24 migration semantics;
- I27 lifecycle semantics;
- I28 appearance behavior.

Current operating condition remains separate from latest completed run outcome.

Do not add a run-history UI.

---

# Tests

Add focused coverage for at least:

## Latest-run persistence

1. successful latest run survives coordinator reconstruction;
2. partial-success latest run survives restart;
3. failed latest run survives restart;
4. canceled latest run preserves retry mode;
5. counts survive restart;
6. prior latest result remains visible while a new run is active;
7. no state file means no fabricated latest run;
8. malformed latest-run data cannot produce renderer history;
9. atomic write failure preserves previous durable record;
10. concurrent project completions do not lose records;
11. no raw errors/private content are persisted.

## Retry

12. Incremental Retry survives restart;
13. Refresh Hierarchy Retry survives restart;
14. Full Retry survives restart;
15. no previous valid mode still produces existing no-retry behavior.

## Project lifecycle

16. successful Keep Local removal clears latest-run state;
17. successful Delete Managed removal clears latest-run state;
18. failed unregister retains latest-run state;
19. storage relocation retains latest-run state;
20. newly registered project receives no stale record.

## Startup recovery

21. safe local transaction recovery runs without network;
22. recovery runs even when automatic sync is paused;
23. recovery occurs before a new writer for that project;
24. storage-unavailable project does not corrupt other project state;
25. existing conflict protection survives restart.

## Move Existing Mirrors restart recovery

26. crash before first move safely clears/finishes recovery;
27. crash after first move safely restores original pool;
28. crash after partial moves safely restores original pool;
29. crash after all moves before config commit restores original pool;
30. crash after config commit recognizes destination as authoritative;
31. occupied original path is never overwritten during recovery;
32. identity mismatch leaves durable recovery-required state;
33. recovery-required state survives another restart;
34. unresolved recovery blocks manual sync;
35. unresolved recovery blocks automatic sync;
36. unresolved recovery blocks conflict filesystem writes;
37. successful recovery clears the durable gate.

## Create Fresh

38. crash before configuration commit keeps original main folder;
39. crash after configuration commit keeps new main folder;
40. later Full failure does not roll back committed storage selection.

---

# Validation

Run focused persistence/recovery tests first.

Then run the complete backend/core suite:

```bash
node --test tests/engine/*.test.cjs tests/integration/*.test.cjs
```

Then:

```bash
npm --prefix code/apps/desktop/renderer run test:run
npm --prefix code/apps/desktop/renderer run build
```

Run applicable:

```text
TypeScript checks
CommonJS syntax checks
native SafeFilesystem checks
I27 lifecycle tests
I28 appearance tests
```

No skips hiding persistence or recovery failures.

Fix all I29 regressions before completion.

---

# Out of scope

Do not implement:

- run-history browser;
- multiple historical sync records;
- analytics;
- logs viewer;
- cloud backup of app state;
- sync resume from an old process;
- configurable scheduler cadence;
- new conflict workflow;
- manual filesystem repair tool;
- update checking;
- update installation;
- signing;
- notarization;
- DMG packaging;
- Homebrew distribution;
- release automation.

Do not refactor unrelated core modules.

---

# Completion

Recommended commit:

```text
feat(desktop): persist run state and harden restart recovery
```

When all required validation passes:

```text
I29 → done
```

Push `main`.

Stop after I29.

Do not automatically start release-engineering work unless it is separately queued and approved.
