# DocNest — Shared Agent Instructions

DocNest is a macOS desktop application that mirrors Notion
projects into local Markdown directories.

## Repository and checkout

- The authoritative repository and sole active development checkout is
  `/Users/setthawut/Projects/DocNest` (`~/Projects/DocNest`).
- Active development uses `stabilization/docnest-v2`.
- `main` remains owner-controlled and retains the original baseline until the
  owner explicitly approves integration. Do not push, force-update or publish
  without explicit authorization.
- `dev/frontend`, `dev/backend`, `feat/macos-small-widget` and
  `archive/repo-cleanup-01/**` preserve historical work. They do not require
  separate active worktrees. Do not recreate worktrees or temporary source
  checkouts without owner authorization.
- Use one writer at a time in this shared checkout. Check branch and working
  state before edits; never discard another session's changes.

## Ownership and authority

- Keep production code, design, views and documentation separate.
- Frontend, Backend and Integration remain component responsibilities, not
  separate checkout locations. Stay within the authorized task scope.
- The owner controls shared contracts and integration into `main`. Do not
  invent or change shared API contracts without approval.
- UI-RECOVERY-01 is the provisional technical stabilization baseline selected
  for repository consolidation. This selection and passing tests are not
  owner product/design acceptance. Do not add features or redesign without
  explicit authorization.
- Never commit credentials or private user data. Keep tokens in macOS Keychain.
- Preserve historical alternatives in archival refs or verified permanent
  backups under `~/DocNest-Backups/`; do not use `/tmp` as durable storage.

## Instruction selection

Before starting work, identify the current Git branch.

- `stabilization/docnest-v2`: Read `agents/integration/AGENTS.md`, plus
  `agents/backend/AGENTS.md` or `agents/frontend/AGENTS.md` for the affected
  component. Their ownership and design/safety rules still apply.
- `main`: Read `agents/integration/AGENTS.md`; owner-controlled work only.
- Historical or unrecognized branches: stop before writable work unless the
  owner has explicitly authorized that branch and task in the current session.

Local task instructions from the owner take precedence over historical
worktree/branch assumptions. Do not switch branches merely to satisfy an
obsolete workflow document.
