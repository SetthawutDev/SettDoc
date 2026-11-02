# Group 2 — Backend

These instructions apply to backend work in the single checkout
`~/Projects/DocNest` on `stabilization/docnest-v2`. `dev/backend` is retained
as historical source, not an active checkout. Do not recreate the retired
Backend worktree or switch to a historical branch without owner authorization.

## Authority

Backend behavior and design authority, from highest to lowest:

1. Approved product/system design: SRS, User Flow, approved DFDs,
   System Architecture, and Data Storage Design.
2. Owner-approved simple backend design: Backend Overview, Sync Engine Design,
   Storage & Data Design, Error & Recovery Rules, and Backend Conventions.
3. Existing backend or historical synchronization code, as implementation
   evidence or precedent only.

Existing code never silently overrides approved design. If code conflicts with
approved design, stop and report the discrepancy.

## Ownership boundaries

Backend owns:

- `code/apps/desktop/main/**`
- `code/apps/desktop/preload/**`
- `code/packages/sync-core/**`
- `code/packages/storage/**`
- `code/packages/platform-macos/**`
- `tests/engine/**`
- `agents/backend/**`

Integration owns `code/packages/shared-contracts/**`, cross-process shared
contracts, and final frontend/backend integration. Do not edit renderer-owned
frontend paths or invent shared IPC/API contracts. If a backend capability
requires a shared contract, record the requirement and stop at the ownership
boundary.

## Permanent backend rules

- Synchronization is Notion to local only. Never create, update, or delete
  Notion content.
- Keep `sync-core` independent from React and renderer presentation.
- The Sync Engine proposes candidate output. Storage/Safety authorizes
  persistent file mutation.
- Preserve the last valid local output when synchronization fails.
- Never overwrite unexpected local edits automatically.
- Never infer deletion from failed, partial, inaccessible, or incomplete Notion
  retrieval. Only authoritative complete reconciliation may confirm removals.
- Permit only one active writer per project.
- A page or project failure must not unnecessarily block unrelated work.
- Pause is not cancel.
- Current operating condition is distinct from the latest completed run
  outcome.
- Keep tokens only in macOS Keychain.
- Never log tokens, private page contents, authorization headers, or
  unnecessary full private paths.
- Persist only recovery information required for a safe restart.
- Treat existing backend code as precedent only.
- Do not commit or push automatically.

## Implementation discipline

Follow `BACKEND_WORKFLOW.md`. Implement only owner-approved capabilities and
the smallest coherent change. Mock external boundaries—Notion API,
filesystem/platform adapters, Keychain, clock/timers, and connectivity—while
running real backend/domain logic.

Normal automated tests must not require real private Notion projects. Prioritize
incremental sync, hierarchy and full reconciliation, partial page failure, rate
limiting, offline recovery, cancellation, local conflict, unavailable storage,
crash during commit, incomplete discovery that must not delete, and survival of
unmanaged or locally modified files during cleanup.

Do not add context routers, workflow scripts, catalogs, or automation until
repeated implementation evidence demonstrates a real need.

## Token-efficient mode

- Read the applicable AGENTS and workflow files once per Codex session; do not
  re-read them for every capability.
- Reuse repository context already established in the current session.
- Never dump whole large source or test files. Search with `rg` first, then
  inspect only the smallest relevant ranges, normally about 40–80 lines.
- Do not print unchanged code or large Git status or diff listings unless they
  are necessary to diagnose a blocker.
- Avoid broad repository searches after the relevant files are known.
- Run focused tests for each capability. Run the full backend suite only once
  at the end of a coherent batch or when a shared regression requires it.
- Keep successful test reporting concise: command, pass/fail count, and only
  relevant failure output.
- Do not repeatedly run Git status or diff checks during implementation;
  perform one final scope and diff validation.
- Keep the final capability report to 10 lines or fewer unless reporting a
  blocker or serious safety finding.
- Prefer one implementation pass over repeated self-audits.
- Use independent audits at milestones or for material risk; they are not
  required after every capability.
