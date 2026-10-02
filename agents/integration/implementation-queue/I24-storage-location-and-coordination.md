# I24 — Storage Location and Coordination

## Baseline

Before editing:

```bash
git status
git branch --show-current
git pull --ff-only origin main
```

Confirm:

- `I23` is complete.
- branch is `main`.
- working tree is clean.

Read:

```text
AGENTS.md
agents/integration/AGENTS.md
```

Then inspect the current:

- Settings storage flow
- UI-08 Change Storage
- sync coordinator/runtime
- project registry
- storage/filesystem safety code

If I23 materially changed project storage identity or folder semantics, stop with `NEEDS_REVIEW`.

---

# Goal

Make **Change Storage Location** fully functional in production.

Required flow:

```text
Settings
→ Change Storage Location
→ native folder picker
→ validate candidate
→ UI-08
   ├─ Move Existing Mirrors
   └─ Create Fresh Mirrors
→ complete safely
→ refresh Settings
```

The current `mainFolder` remains authoritative until the storage change reaches its safe commit point.

---

# Current gaps

At the prepared baseline:

- Settings immediately writes `mainFolder` after folder selection.
- UI-08 exists only as frontend/mock behavior.
- `DocNestApp` does not route to a live UI-08 flow.
- I22 already introduced project-operation quiescing/barriers.

Reuse the existing coordination model where practical.

Do not create a second large operation-management system.

---

# 1. Stage the new storage location

When changing an existing storage location:

1. open the native macOS folder picker;
2. canonicalize the selected directory;
3. validate that it:
   - exists;
   - is a directory;
   - is writable;
   - is safe;
4. reject:
   - the current folder;
   - ancestor/descendant relationships between old and new roots;
5. store it only as a pending candidate.

Do **not** update:

```text
settings.mainFolder
```

during folder selection.

Canceling the picker changes nothing.

If no main folder is configured yet, the existing initial-storage setup may remain simple and does not need UI-08.

---

# 2. Wire production UI-08

Create the live Change Storage service and navigation.

Required flow:

```text
Settings
→ Change Storage Location
→ valid candidate selected
→ UI-08
```

UI-08 already supports:

```text
Move Existing Mirrors
Create Fresh Mirrors
moving
creatingFresh
moved
createdFresh
failure states
```

Do not redesign UI-08.

Cancel before starting an operation must:

```text
discard pending candidate
→ preserve current mainFolder
→ return to Settings
```

After success:

```text
return to Settings
→ refresh storage state
```

---

# 3. Coordinate storage changes globally

A storage change affects every configured project.

Before migration starts:

```text
block new project operations
→ pause automatic work
→ cancel active sync runs
→ wait for active project filesystem operations to finish
→ perform storage operation
```

While migration is active, block:

- manual sync
- retry
- automatic sync
- conflict-resolution writes
- other project filesystem mutations

Reuse or minimally generalize I22 coordination.

Preserve previous global/project pause states and restore them if the operation fails before the configuration commit point.

Do not redesign the scheduler.

---

# 4. Move Existing Mirrors

`Move Existing Mirrors` relocates the **entire existing project directories**.

This is not managed-file cleanup.

Preserve:

- DocNest-managed files
- locally modified files
- unmanaged files
- user-created nested content
- conflict-protected files
- `.docnest` state belonging to the mirror

Derive source and target paths only from:

```text
registered project configuration
+ current mainFolder
+ pending new mainFolder
```

Renderer must never provide filesystem paths to move.

## Safety requirements

Do not:

- merge into an existing target project directory;
- overwrite target files;
- recursively delete unrelated content;
- follow unsafe symlinks outside controlled roots;
- change `mainFolder` before all project moves are safely prepared.

If a target project directory already exists:

```text
fail safely
→ preserve old configuration
```

If migration fails before commit:

```text
old mainFolder remains authoritative
→ existing mirrors remain usable
```

Use staging/rollback where needed to prevent a half-migrated pool.

For cross-volume moves:

```text
either implement a verified safe move
or fail without changing configuration/data
```

Do not rename `relativeMirrorFolder`.

---

# 5. Create Fresh Mirrors

`Create Fresh Mirrors` must leave all existing mirrors untouched.

Required flow:

```text
validate target folder
→ validate all target project paths are unused
→ quiesce project operations
→ commit new mainFolder
→ start one Full sync per configured project
```

Do not overwrite existing filesystem content at target project paths.

Old mirrors remain unchanged.

After `mainFolder` is successfully committed, start:

```text
Full sync
```

for each configured project using the existing coordinator.

Do not:

- create fake run history;
- rollback the new storage location because a later Full sync fails;
- create another first-sync implementation.

The storage-change UI does not need to wait for all Full syncs to finish.

Normal Dashboard/Project sync state should show those runs.

---

# 6. Commit-point behavior

Before the storage configuration is committed:

```text
old mainFolder stays active
project registry unchanged
pause state recoverable
```

After the new configuration is committed:

```text
new mainFolder is authoritative
```

Do not display misleading messages claiming the old storage is still active after commit.

Failures should expose only safe user-facing information.

Never show raw:

- filesystem errors
- internal error codes
- IPC details
- manifest data
- internal paths not already intentionally visible

---

# 7. Desktop contract

Add the smallest dedicated contract needed for:

```text
select candidate folder
get pending storage-change state
move existing mirrors
create fresh mirrors
cancel pending change
```

Validate exact command shapes.

Renderer may choose an action but must not supply mutation paths.

---

# 8. Duplicate-action protection

Only one storage migration may run at a time.

Repeated clicks such as:

```text
Move Existing Mirrors × 3
Create Fresh Mirrors × 2
```

must not start duplicate operations.

Disable incompatible controls while migration is active.

---

# Tests

Add focused coverage for:

## Candidate selection

1. picker cancel changes nothing.
2. invalid/unwritable directory is rejected.
3. current folder is rejected.
4. ancestor/descendant storage roots are rejected.
5. selecting a candidate does not update `mainFolder`.

## Navigation / UI-08

6. valid selection opens production UI-08.
7. cancel discards candidate and preserves old storage.
8. success returns to refreshed Settings.
9. duplicate migration submissions are blocked.

## Coordination

10. active sync is canceled and drained.
11. new manual sync is blocked.
12. retry is blocked.
13. automatic work does not start.
14. filesystem-writing conflict operations cannot race migration.
15. previous pause state is restored on pre-commit failure.

## Move Existing Mirrors

16. managed files survive.
17. modified files survive.
18. unmanaged files survive.
19. target collisions fail safely.
20. failed move preserves old configuration and mirrors.
21. successful move updates `mainFolder`.
22. project-relative folder names remain unchanged.

## Create Fresh Mirrors

23. old mirrors remain untouched.
24. target collisions are rejected.
25. new `mainFolder` is committed safely.
26. exactly one Full sync starts per configured project.
27. later Full-sync failure does not rollback storage configuration.

---

# Validation

Run focused tests for:

- Settings IPC/contracts
- storage-change runtime
- coordinator/barriers
- filesystem migration
- UI-08 live service/navigation

Then run:

```bash
npm --prefix code/apps/desktop/renderer run test:run
npm --prefix code/apps/desktop/renderer run build
```

Run relevant CommonJS/TypeScript syntax and type checks.

Run native filesystem tests if native code is changed.

Fix every regression introduced by I24.

---

# Out of scope

Do not implement:

- root-title folder renaming
- migration of existing naming conventions
- general queue/scheduler redesign
- Menu Bar
- quit/background lifecycle
- latest-run persistence
- Light/Dark theme work
- update/release packaging
- general I25 UX hardening

Do not refactor unrelated modules.

---

# Git workflow

After validation:

```bash
git status
git diff --stat
```

Stage only relevant files.

Recommended commit:

```bash
git commit -m "feat(desktop): wire safe storage relocation"
```

Push:

```bash
git push
```

Do not force-push, rebase shared history, or merge unrelated branches.

Update:

```text
queue.yaml
I24 → done
```

Then continue only according to the implementation queue rules.
