# Backend Implementation Workflow

1. Confirm the branch is `dev/backend`.
2. Read the root `AGENTS.md`, `agents/backend/AGENTS.md`, and this workflow once
   per Codex session; reuse the established repository context for later
   capabilities in that session.
3. Read only the approved backend design sources needed for the current
   capability.
4. Inspect the exact target package.
5. If implementation precedent exists, use at most one relevant precedent
   unless a concrete question requires more.
6. Implement the smallest coherent capability.
7. Run focused tests and keep successful output concise: command, pass/fail
   count, and only relevant failure output.
8. If the capability can mutate, preserve, or delete data, also run the
   relevant failure and safety tests.
9. Run the full backend gate once at the end of a coherent batch, or earlier
    only when a shared regression requires it.
10. Update `agents/backend/backend-run-state.yaml` without overstating progress.
11. Leave owner review pending.
12. Never commit or push unless the owner explicitly requests it.

If implementation conflicts with approved design, stop and report the
discrepancy. If a capability requires a shared contract, record the requirement
and stop at the Integration ownership boundary.

## Token-efficient mode

- Use `rg` or another narrow search first, then inspect only the smallest
  relevant source or test ranges, normally about 40–80 lines. Never dump whole
  large files.
- Do not print unchanged code or large Git status or diff listings unless a
  blocker requires them.
- Avoid broad repository searches after the relevant files are known.
- Do not repeatedly run Git status or diff checks during implementation. Make
  one final scope and diff validation.
- Prefer one implementation pass over repeated self-audits.
- Independent audit is milestone- or risk-based, not required after every
  capability.
- Keep the final capability report to 10 lines or fewer unless reporting a
  blocker or serious safety finding.
