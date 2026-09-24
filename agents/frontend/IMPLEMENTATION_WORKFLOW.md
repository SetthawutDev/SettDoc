# DocNest Frontend Implementation Workflow

## Authority and scope

Use this workflow only on `dev/frontend` and only inside the paths owned by the
Render & Experience agent. It does not authorize edits to shared contracts,
Electron main/preload code, backend code, or Integration-owned files.

Source authority, from strongest to weakest:

1. UI Structure
2. UI Specification
3. User Flow
4. `design/DESIGN.md`
5. normalized owner-approved Stitch HTML, for composition only
6. existing renderer code and tests

Prototype JavaScript, mock values, CDN imports, and apparent API/IPC shapes in
Stitch HTML have no product or integration authority.

## Start of an implementation run

Read this file once. Do **not** read the complete implementation run state at
startup; the compact surface router reports the target's owner and implementation
status. Read `agents/frontend/implementation-run-state.yaml` only when resuming an
interrupted task, investigating a state discrepancy, or recording final results.
Never load `agents/frontend/archive/implementation-run-history.yaml` during normal
implementation.

For every run:

1. Confirm branch `dev/frontend` and read the root and frontend `AGENTS.md` files.
2. Confirm `design/DESIGN.md` has `status: OWNER APPROVED`.
3. Confirm the target surface has `owner: approved` in
   `agents/frontend/stitch-run-state.yaml`.
4. Run `ruby agents/frontend/tools/ux_context.rb --validate`.
5. Run `ruby agents/frontend/tools/stitch_reference.rb validate`.
6. Run `ruby agents/frontend/tools/implementation_context.rb UI-XX`; this is the
   normal and sufficient per-surface context entry point.
7. Inspect only the relevant renderer files, tests, and approved technical sources.
8. Apply the toolchain gate before production edits: do not select or reconstruct
   a framework, package layout, package manager, build/test system, Electron window
   strategy, or dependency set that is not present in local code or explicitly
   approved technical sources.

Record concise current command results, changed paths, blockers, and Integration
needs in the active implementation run state before stopping. Archive superseded
run history instead of growing the active state indefinitely.

## Compact context routing

At the start of a numbered surface, run:

```bash
ruby agents/frontend/tools/implementation_context.rb UI-XX
```

This emits a validated compact summary containing surface identity/type, behavior
rules, visible information/actions, important states, composition, reuse,
Integration reminders, and prohibitions. Normal routing reads **zero HTML files**
and does not print full source excerpts.

Read `design/DESIGN.md` once per implementation run. Do not reread it, this
workflow, AGENTS files, or another unchanged shared file without a concrete
reason. Do not read the active state unless one of the cases above applies. Never
preload future surfaces.

### Recovery only

Directly reading `views/stitch-approved/screens/UI-XX-*.html` is prohibited during
normal implementation. It is allowed only when all of the following are true:

1. the compact context was loaded first;
2. relevant existing components/tests were inspected;
3. one specific visual/composition ambiguity remains;
4. the reason is recorded in the implementation run state; and
5. only the target surface's normalized HTML is read narrowly.

Never read the raw Stitch bundle. For a behavior ambiguity, use
`implementation_context.rb --recovery-ux UI-XX`; add `--secondary` only when the
mapped secondary clarification is actually needed. UI sources still override the
composition reference.

Never use Stitch MCP, the Stitch website,
screenshots, image inspection, Computer Use, or browser automation as an
implementation reference.

## File-read discipline

The following is a hard source-read budget before the first production edit:

1. map candidate filenames and imports first with narrow `rg --files` and `rg -n`
   queries;
2. inspect exports, component props, types, and function signatures before reading
   full implementations;
3. use at most one existing feature as the implementation precedent, reading only
   the portions relevant to the target surface;
4. do not read whole CSS files; locate selectors and tokens first, then inspect only
   the necessary ranges;
5. read no more than approximately 400 lines of renderer source before the first
   edit unless Codex first states the specific unresolved question that requires
   exceeding the budget.

Within that budget, read only the target feature, directly reused
components/services, and relevant tests. Expand to another file only for a
concrete dependency or failing assertion.

Do not dump or inspect the entire renderer tree. Broad repository searches must
exclude session transcripts, for example:

```bash
rg "pattern" . -g '!codex-session-*.md' -g '!node_modules/**' -g '!dist/**'
```

Never search or read `codex-session-*.md` during normal implementation.

## Integration requirements

Record missing shared-contract or main/preload capabilities in
`agents/frontend/integration-requirements.yaml`. State the renderer-visible need
and evidence without proposing IPC channel names, shared type shapes, backend
module names, or implementation-owned behavior.

The renderer boundary remains:

```text
React UI -> renderer-side service adapter -> approved typed desktop API
         -> secure preload/IPC -> Engine
```

Mocks may implement only the renderer-side interface and approved UI-visible
states. They must not become a competing shared contract.

## Implementation sequence

1. Load compact context for exactly one owner-approved target.
2. Map the target onto existing primitives, feature/controller and mock service.
3. Implement and run only target surface/component tests while iterating, e.g.:

   `npm run test:run -- src/features/<feature>/<target>.test.tsx`

4. After target tests pass, run the full gate once:

   `npm run typecheck`

   `npm run test:run`

   `npm run build`

5. Record actual results and stop at the requested surface.

Repeat the full gate during iteration only when shared infrastructure changes.

Do not create speculative abstractions, duplicate design systems, or numbered
screen placeholders during foundation setup.

## Per-screen prompt size

Permanent rules already live in root/frontend AGENTS, this workflow and
`design/DESIGN.md`; do not repeat them in every implementation prompt. A normal
per-screen prompt needs only:

- target UI;
- owner approval/current implementation state;
- `ruby agents/frontend/tools/implementation_context.rb UI-XX`;
- task-specific constraints or acceptance checks; and
- the stop condition.
