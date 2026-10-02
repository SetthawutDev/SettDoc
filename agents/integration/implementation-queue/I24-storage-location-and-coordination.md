# I24 — Storage Location and Coordination

## Preflight

Before editing:

- Confirm `I23` is complete on current `main`.
- Read current Settings, Change Storage UI-08, sync coordinator/runtime, storage safety, and project registry code.
- Verify the current product still uses one shared `mainFolder` plus per-project `relativeMirrorFolder`.
- If I23 materially changed storage identity or project registration semantics, stop with `NEEDS_REVIEW`.

Do not access external requirements. This file is authoritative for I24 behavior.

## Goal

Make Change Storage Location a real production flow and coordinate it safely with project operations.

Required flow:

```text
Settings
→ Change Storage Location
→ native macOS folder picker
→ validate candidate without changing current configuration
→ UI-08
   ├─ Move Existing Mirrors
   └─ Create Fresh Mirrors
→ success
→ Settings/Dashboard use new main folder
```

The currently configured folder must remain authoritative until the chosen operation reaches its safe commit point.

## Current known gap

At the prepared baseline:

- Settings `chooseMainFolder` immediately writes `mainFolder`.
- UI-08 exists only as frontend/mock behavior.
- `DocNestApp` does not route to a live Change Storage surface.
- I22 introduced project-operation quiescing/barriers; reuse or minimally generalize those concepts rather than creating a second large coordination framework.

## Required behavior

### 1. Stage, do not immediately persist, a replacement folder

When Settings chooses a new folder while a current main folder already exists:

- open the native directory picker;
- canonicalize and validate the selected directory;
- require it to exist, be a writable directory, and be safe;
- reject the same folder;
- reject old/new ancestor-descendant relationships that could make migration recursive or ambiguous;
- do not change `settings.mainFolder` yet;
- expose a pending storage-change snapshot for UI-08.

Canceling the picker changes nothing.

Initial setup where no main folder exists may keep the existing simple setup behavior if that is still required by Add Project; do not force a migration dialog when there is no existing storage pool.

### 2. Production UI-08

Create the live Change Storage service and production navigation.

Settings:
```text
Change Storage Location
→ picker succeeds
→ UI-08 opens
```

UI-08 already defines:
- current path;
- new path;
- Move Existing Mirrors;
- Create Fresh Mirrors;
- moving/creating progress;
- success/failure states.

Do not redesign UI-08.

Cancel before execution clears the pending candidate and leaves configuration unchanged.

After success, return to Settings with refreshed state.

### 3. Global storage-change barrier

Storage migration must coordinate all configured projects.

During an active storage change:

- no new manual sync may start;
- no retry may start;
- automatic work must not start;
- conflict resolution and other filesystem-writing project operations must not race migration;
- active runs are canceled and drained before filesystem migration begins.

Preserve the user's previous global/project pause settings and restore them if the operation fails before committing the new storage configuration.

Reuse/refactor I22 coordination where clean. Do not build a general job-orchestration subsystem.

### 4. Move Existing Mirrors

Move means relocating the existing local project mirror directories, including user-created or modified content inside those project directories. This operation is not managed-file cleanup.

Safety requirements:

- derive source/target project paths from registered configuration only;
- renderer never supplies filesystem paths to mutate;
- do not merge a project into an already-existing target directory;
- do not overwrite arbitrary files at the destination;
- do not follow unsafe symlinks outside controlled paths;
- preserve all bytes/content inside the project mirror, including unmanaged user files;
- do not change `mainFolder` until all projects are safely staged/relocated;
- on pre-commit failure, keep the old configuration authoritative and preserve the old mirrors;
- use rollback/staging where necessary to avoid a half-configured pool;
- cross-volume moves must either be handled safely or fail while preserving the original configuration and data.

After the new pool is safely usable:
- persist the new `mainFolder`;
- old locations may be cleaned only when doing so is proven safe;
- never treat deletion of arbitrary neighboring files in the old main folder as part of migration.

Do not rename project-relative folders in I24.

### 5. Create Fresh Mirrors

Create Fresh means:

- old project mirror directories remain untouched;
- validate that each target relative project directory at the new main folder is safe and does not collide with existing filesystem content;
- quiesce current project operations;
- switch `mainFolder` to the new validated folder at a safe commit point;
- start one Full sync for each configured project using the existing coordinator;
- do not invent fake latest-run results;
- do not rollback the storage setting merely because a subsequently started Full sync fails;
- normal live sync state reports those failures.

Do not wait for every Full sync to finish before allowing the storage-change UI to complete unless the current architecture already provides a simple bounded way to do so.

### 6. Failure behavior

Before the configuration commit point:
- old `mainFolder` remains configured;
- project registry remains intact;
- previous pause state is restored;
- UI-08 reports a safe failure/original-unavailable state.

After the configuration commit point:
- do not falsely claim the old configuration is still active;
- report truthful safe status and preserve data.

No raw filesystem/internal error codes in renderer text.

### 7. Contract/security

Add the smallest dedicated desktop contract needed for staged storage change and UI-08 actions.

Validate exact command shapes.

Never accept arbitrary source/target project paths from renderer input.

## Tests

Add focused coverage for at least:

1. picker cancellation changes nothing;
2. invalid/unwritable replacement is rejected;
3. same folder is rejected;
4. ancestor/descendant old/new storage roots are rejected;
5. candidate selection does not immediately persist `mainFolder`;
6. Settings opens live UI-08 after valid selection;
7. UI-08 Cancel preserves old configuration;
8. active project sync is canceled/drained before migration;
9. new manual/retry/automatic work is blocked during migration;
10. Move preserves modified and unmanaged files;
11. Move does not overwrite an existing target project directory;
12. Move failure before commit leaves old configuration/data authoritative;
13. successful Move updates `mainFolder`;
14. Create Fresh leaves old mirrors unchanged;
15. Create Fresh rejects target directory collisions;
16. Create Fresh updates `mainFolder` and starts exactly one Full run per configured project;
17. Full-sync failure after Create Fresh does not rollback project registration/storage selection;
18. previous pause state is restored on pre-commit failure;
19. duplicate migration submissions are guarded;
20. successful UI-08 flow returns to refreshed Settings.

Run focused backend/integration tests plus:

```bash
npm --prefix code/apps/desktop/renderer run test:run
npm --prefix code/apps/desktop/renderer run build
```

Run syntax/type checks for changed CommonJS/TypeScript and any native code changed.

## Out of scope

Do not implement:
- root-title folder renaming;
- migration of old project naming conventions;
- Menu Bar/background quit lifecycle;
- latest-run persistence;
- Light/Dark theme work;
- update/release packaging;
- broad scheduler redesign;
- I25 UX hardening beyond what is required to make UI-08 functional.

## Completion

Recommended commit:

```text
feat(desktop): wire safe storage relocation
```

Update `queue.yaml`: I24 → `done`.

Then push `main` and continue only according to the queue runner rules.
