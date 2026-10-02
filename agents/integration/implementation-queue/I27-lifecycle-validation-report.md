# I27 lifecycle validation report

Status: **PASS**. I27 review is resolved; no commit, push, pull,
branch switch, merge, or rebase was performed. No later task was inspected or started.

## Implementation

- Single-instance lock precedes service initialization. Application services and
  coordinator startup are process-owned and initialized once.
- One main-window owner creates, hides, restores, focuses and recreates the UI.
  Normal macOS close hides without stopping scheduling or active synchronization.
- Native template tray images and menu contain only status, Sync All, Open App,
  and Quit with native separators. Status refreshes before presentation. Sync All
  uses registry identities and serial Incremental submissions through the existing
  coordinator, protecting against duplicates, active projects and barriers.
- Explicit application Quit/Cmd+Q and native menu Quit open the existing UI-10
  over current renderer content through a small validated lifecycle IPC boundary.
  Only the owning main renderer may invoke that boundary. Preload subscriptions
  remove Electron events and clean up listeners.
- Background continuation verifies coordinator and tray availability before hiding;
  failure keeps the recovery dialog visible. Confirmed shutdown blocks new work,
  stops the scheduler, cancels active runs, drains registration/storage/removal and
  runtime operations through existing quiescence, then removes the tray and quits.
  Interrupted work cannot be recorded as successful. Persistent pause state is
  preserved.
- Startup reconciles the saved login preference; login launches initialize
  background services without displaying the main window unless recovery or an
  explicit second launch requires it. Existing Settings behavior is retained.

## Final automated validation

Rerun on the final I27 implementation after the safety edits to login-item
query/reconciliation, native Sync All read-failure handling, and registration-drain
waiting. All commands exited successfully.

- Focused main/menu/quit/shutdown/Start at Login/preload tests: **31 passed**.
- Focused renderer UI-10 (including live lifecycle), UI-11 and Settings tests:
  **49 passed** across 5 files.
- Full `node --test tests/engine/*.test.cjs tests/integration/*.test.cjs`:
  **578 passed**, zero failures, cancellations or skips. Includes native
  SafeFilesystem compilation and safety/recovery checks.
- Full renderer `test:run`: **235 passed** across 29 files.
- Renderer `build`, including `tsc --noEmit`: passed.
- CommonJS syntax: **86 files passed**.
- `git diff --check`: passed on the final tree, including this report and the
  I27 queue status update.

Final rerun logs are under `/tmp/docnest-i27-final-*.log` (focused-main,
focused-renderer, core, renderer, build, and syntax). They are not production
files or committed artifacts.

## Automated Electron smoke limitation

An additional live Electron smoke test was attempted with temporary userData,
no configured projects or credentials, and intercepted login-item APIs to avoid
changing host login registration. It intended to exercise the real production
entry, native tray/menu, close/restore, preload/UI-10, continuation and drained Quit.
The Electron executable exited **134 (SIGABRT)** without any output. This is an
automated smoke-environment limitation, not a reproduced production lifecycle
defect. The attempt could not establish native behavior in that environment;
the owner subsequently validated the real application successfully as below.
No forced termination, sandbox bypass or host login-item mutation was attempted.

## Owner-performed native macOS smoke validation

The owner manually launched the real Electron application from a normal macOS
Terminal after the automated smoke attempt aborted. The owner reported **PASS**
for all of the following:

- DocNest launched successfully and the main window rendered correctly.
- The native menu-bar item was available.
- Closing the main window kept DocNest running.
- Open App restored the window.
- Explicit Quit/Cmd+Q opened UI-10.
- Cancel kept the application running.
- Quit and Stop Syncing exited normally.

This native validation was performed by the owner; it was not an automated rerun.

## Final conclusion

**PASS**. Final automated validation and successful owner-performed native macOS
smoke validation resolve the I27 review. Only I27 is changed from `needs_review`
to `done` in the queue. No later task was inspected, started, or modified.
