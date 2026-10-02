# I27 — macOS App Lifecycle and Menu Bar

## Preflight

Before editing:

```bash
git status
git branch --show-current
git pull --ff-only origin main
```

Confirm:

- I26 is complete.
- branch is `main`.
- working tree is clean.
- core-system validation remains green.

Read:

```text
AGENTS.md
agents/integration/AGENTS.md
design/DESIGN.md
agents/frontend/implementation-context.yaml
agents/frontend/integration-requirements.yaml
```

Inspect the current:

- Electron main-process lifecycle
- main-window creation
- sync coordinator startup/shutdown
- Settings / Start at Login behavior
- UI-10 Explicit Quit Confirmation
- UI-11 Menu Bar presentation model
- Dashboard Sync All behavior

If implementation requires changing established sync, filesystem, conflict, removal, or storage semantics:

```text
NEEDS_REVIEW
```

Do not redesign core synchronization.

---

# Goal

Complete the production macOS application lifecycle.

Required behavior:

```text
manual launch
→ background coordinator starts
→ menu bar becomes available
→ main window opens

main window Close
→ main window hides
→ DocNest keeps running
→ synchronization continues

menu bar Open App
→ restore/focus existing main window

menu bar Sync All
→ run one Incremental sync request for all configured projects
→ reuse existing synchronization flow

explicit Quit
→ UI-10
   ├─ Continue Syncing in Background
   └─ Quit and Stop Syncing
```

The application must use one process, one coordinator, and one synchronization system.

---

# Current baseline

At the prepared baseline:

- `main.cjs` creates the main window after `syncCoordinator.start()`.
- macOS `window-all-closed` already avoids calling `app.quit()`.
- closing the BrowserWindow currently destroys the window rather than intentionally hiding it.
- `before-quit` currently calls only `syncCoordinator.stop()`.
- scheduler `stop()` stops future timer evaluation but does not by itself guarantee active work is canceled and drained.
- Settings already calls:

```text
app.setLoginItemSettings({ openAtLogin })
```

- persisted `startAtLogin` already exists.
- UI-10 renderer components and mocks exist but have no production live lifecycle service.
- UI-11 renderer presentation/types exist but have no native menu-bar integration.
- no second synchronization engine or lifecycle subsystem is required.

---

# 1. One application instance

DocNest must operate as one macOS application instance.

Use the Electron application lifecycle to prevent multiple independent DocNest processes from creating separate:

```text
sync coordinators
schedulers
menu bar items
main windows
```

If a second launch occurs:

```text
existing DocNest instance
→ show/focus main window
```

Do not start another coordinator.

---

# 2. Main-window ownership

Maintain one logical main application window.

Provide a small lifecycle abstraction for:

```text
create
show
focus
hide
restore
query availability
```

Do not scatter BrowserWindow lifecycle logic across unrelated IPC modules.

### Manual launch

A normal manual application launch should:

```text
start background runtime
→ create menu bar
→ show main window
```

### Open App

From the menu bar:

```text
if window exists
→ restore if minimized
→ show
→ focus

if window does not exist
→ recreate
→ show
→ focus
```

Never create duplicate main windows.

---

# 3. Closing is not Quit

Preserve the established product rule:

```text
Closing is not Quit.
```

On macOS, clicking the main window close control must:

```text
hide the main window
```

and must **not**:

- stop the coordinator;
- cancel synchronization;
- stop automatic scheduling;
- remove the menu bar item;
- open UI-10;
- call `app.quit()`.

Background work remains available.

The window can later be restored through:

```text
Dock/app activation
or
Menu Bar → Open App
```

Do not treat ordinary window close as explicit Quit.

---

# 4. Native macOS Menu Bar

Implement production UI-11 as a **native macOS menu-bar item/menu**.

Do not use the renderer `MenuBarPreview` as the production menu.

The existing renderer UI-11 remains a presentation/reference artifact.

The native menu must contain exactly:

```text
DocNest status
──────────────
Sync All
Open App
──────────────
Quit
```

Do not add:

- project lists;
- per-project actions;
- Settings;
- progress details;
- sync-mode selection;
- diagnostics;
- logs.

Use native menu presentation and conventional macOS grouping.

---

# 5. Menu-bar status

Use the existing canonical UI-11 status vocabulary:

```text
connected
syncing
paused
offline
storageUnavailable
disconnected
unableToStart
```

Derive status from existing application state.

Recommended precedence:

```text
background unavailable
→ unableToStart

Notion connection unavailable
→ disconnected

configured storage unavailable
→ storageUnavailable

global automatic synchronization paused
→ paused

any project actively synchronizing
→ syncing

known current network-offline condition
→ offline

otherwise
→ connected
```

Do not introduce background network polling solely for UI-11.

If no canonical runtime offline signal exists, use only existing trustworthy state rather than inventing connectivity detection.

Refresh the native menu whenever relevant application state changes or immediately before opening the menu.

---

# 6. Menu Bar → Sync All

UI-11 Sync All is always:

```text
Incremental
```

It does not expose mode selection.

Route the action through the existing synchronization coordinator.

Do not create:

- another scheduler;
- another worker;
- another queue;
- another sync implementation.

Use the configured project registry as the source of project identities.

Behavior:

```text
Sync All
→ submit Incremental synchronization
→ each configured eligible project uses existing coordinator rules
```

Preserve existing:

- duplicate-run protection;
- project barriers;
- storage-change barriers;
- removal barriers;
- pause semantics;
- current coordinator concurrency rules.

Do not open Detailed Progress automatically.

If Sync All is unavailable, disable the native menu item.

---

# 7. Explicit Quit opens UI-10

Only an explicit Quit request opens UI-10.

Explicit Quit includes at least:

```text
Menu Bar → Quit
standard application Quit / Cmd+Q
```

Ordinary main-window close must never open UI-10.

If the main window is hidden when Quit is requested:

```text
restore/show main window
→ open UI-10
```

Do not immediately terminate the process.

---

# 8. Wire production UI-10

Use the existing:

```text
QuitConfirmation
QuitConfirmationController
quit-confirmation.types.ts
```

Do not redesign UI-10.

Create the smallest live lifecycle service/contract needed to support:

```text
quitAndStopSyncing
continueInBackground
retryContinueInBackground
cancel
```

UI-10 must remain a contextual modal, not a navigation destination.

---

# 9. Continue Syncing in Background

Before hiding the application UI, confirm that background operation is available.

Required flow:

```text
Continue Syncing in Background
→ confirm coordinator is running
→ confirm menu bar is available
→ mark UI-10 continued
→ hide main window
```

Do not cancel active synchronization.

Do not pause automatic synchronization.

If background continuation cannot be confirmed:

```text
main window remains visible
→ UI-10 shows unableToStart
```

The user may:

```text
Try Again
Quit and Stop Syncing
Cancel
```

Never hide the only visible recovery surface before background availability is confirmed.

---

# 10. Quit and Stop Syncing

Explicit full shutdown must safely stop background activity.

Required sequence:

```text
block new synchronization work
→ stop future scheduler evaluation
→ cancel active synchronization
→ drain active project operations
→ finish safe shutdown
→ remove menu bar item
→ quit application
```

Reuse existing coordinator/scheduler quiescence behavior.

Add the smallest lifecycle-safe coordinator shutdown operation required.

Do not modify persistent pause settings merely because the application is quitting.

Do not mark interrupted work as successfully completed.

Do not force termination while filesystem-writing work is still known to be active.

After safe shutdown is complete:

```text
app.quit()
```

must be allowed to terminate without reopening UI-10 recursively.

Use an explicit internal shutdown/confirmed-quit state rather than fragile event recursion.

---

# 11. App activation

On macOS:

```text
Dock click / app activation
→ show existing main window
or
→ recreate it if necessary
```

Activation must not create a second coordinator or menu bar item.

---

# 12. Start at Login

Keep the existing Settings control and stored value.

Verify that changing Start at Login updates both:

```text
macOS login-item state
+
DocNest persisted setting
```

On application startup, reconcile the persisted preference with the macOS login-item configuration where appropriate.

A launch triggered by the login item should initialize:

```text
runtime
coordinator
menu bar
background synchronization
```

without unnecessarily stealing focus or forcing the main window visible.

A normal manual launch should continue to show the main window.

Do not add new startup settings.

---

# 13. Background lifecycle ownership

The background coordinator belongs to the application process, not to a BrowserWindow.

Therefore:

```text
window hidden
≠
coordinator stopped
```

and:

```text
window recreated
≠
coordinator recreated
```

Initialize application-wide services once per process.

The main window is only a UI surface over those services.

---

# 14. Do not change core semantics

Preserve I18–I26 behavior.

Do not change:

- sync algorithms;
- scheduler cadence;
- conflict semantics;
- SafeFilesystem rules;
- managed removal semantics;
- Add Project behavior;
- storage migration semantics;
- project registry semantics;
- credential storage.

If lifecycle integration exposes a genuine defect, make only the smallest compatible fix and add regression coverage.

If a fix requires a new product decision:

```text
NEEDS_REVIEW
```

---

# Tests

Add focused lifecycle/integration coverage for:

1. application services initialize once;
2. second-instance launch does not create another coordinator;
3. second-instance launch restores/focuses the main window;
4. normal main-window close hides instead of quitting;
5. closing the main window does not cancel active sync;
6. closing the main window does not stop automatic scheduling;
7. app activation restores the main window;
8. menu bar is created once;
9. Open App restores/focuses the existing main window;
10. menu bar exposes exactly Sync All, Open App, and Quit plus status;
11. Sync All uses Incremental mode;
12. Sync All routes through the existing coordinator;
13. duplicate/incompatible Sync All action is prevented;
14. menu status reflects connected/syncing/paused/storage/disconnected states;
15. normal close never opens UI-10;
16. explicit Menu Bar Quit opens UI-10;
17. Cmd+Q/application Quit opens UI-10;
18. canceling UI-10 keeps the application running;
19. Continue in Background confirms availability before hiding;
20. failed background confirmation keeps the main window visible;
21. Quit and Stop Syncing stops scheduling;
22. Quit and Stop Syncing cancels/drains active work;
23. confirmed shutdown does not recursively reopen UI-10;
24. Start at Login updates macOS and persisted state;
25. login-item startup initializes background services without duplicate instances.

Preserve existing renderer tests for UI-10 and UI-11 presentation behavior.

---

# Validation

Run focused tests for:

```text
main-process lifecycle
menu-bar lifecycle
quit lifecycle
sync coordinator shutdown
settings / Start at Login
renderer UI-10
renderer UI-11
```

Then run:

```bash
node --test tests/engine/*.test.cjs tests/integration/*.test.cjs

npm --prefix code/apps/desktop/renderer run test:run
npm --prefix code/apps/desktop/renderer run build
```

Run applicable:

```text
TypeScript checks
CommonJS syntax checks
native safety checks
```

if touched by the implementation.

Fix all I27 regressions before completion.

---

# Out of scope

Do not implement:

- Light/Dark system theme work
- visual redesign
- latest-run persistence
- update installation
- release packaging
- DMG creation
- signing/notarization
- Homebrew distribution
- new scheduler behavior
- configurable synchronization cadence
- new menu-bar controls
- post-I27 release work

Do not refactor unrelated core modules.

---

# Completion

Recommended commit:

```text
feat(desktop): complete macOS app lifecycle
```

When the task has passed all required validation:

```text
I27 → done
```

Push `main`.

Stop after I27.

Do not automatically start I28 unless it is separately queued and approved.
