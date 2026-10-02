# DocNest Frontend Implementation Workflow

## Authority and scope

Use this workflow only on `dev/frontend` and only inside the paths owned by the
Render & Experience agent. It does not authorize edits to shared contracts,
Electron main/preload code, backend code, or Integration-owned files.

Source authority is scoped by concern:

1. UI Structure, UI Specification, and User Flow define product behavior.
2. `design/DESIGN.md` defines shared semantics and canonical visual rules.
3. The complete owner-approved normalized Stitch HTML defines the exact
   surface-specific visual composition.
4. Existing renderer code and tests are implementation precedent, not visual
   authority.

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
7. Read the complete normalized approved Stitch HTML path printed for the current
   surface exactly once. Do not preload another surface's HTML.
8. Inspect only the relevant renderer files, tests, and approved technical sources.
9. Apply the toolchain gate before production edits: do not select or reconstruct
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
Integration reminders, prohibitions, and the exact current-surface normalized
reference path. After routing, read that complete normalized HTML file exactly
once. It is the normal surface-specific visual/composition reference.

Read `design/DESIGN.md` once per implementation run. Do not reread it, this
workflow, AGENTS files, or another unchanged shared file without a concrete
reason. Do not read the active state unless one of the cases above applies. Never
preload future surfaces or their normalized HTML.

### Approved normalized visual reference

For every owner-approved surface implementation or refactor:

1. run `implementation_context.rb UI-XX`;
2. read the complete normalized approved Stitch HTML for that current surface
   exactly once;
3. do not read another surface's HTML until work advances to that surface; and
4. never read raw Stitch bundles or generated Stitch package/runtime artifacts.

The normalized HTML does not count toward the approximately 400-line renderer
source-read budget. Prototype JavaScript, mock values, CDN configuration, apparent
API shapes, and generated implementation details inside it are not product,
Integration, or implementation authority.

For behavioral ambiguity, use `implementation_context.rb --recovery-ux UI-XX`;
add `--secondary` only when the mapped secondary clarification is actually needed.
UI Structure, UI Specification, and User Flow remain behavioral authority.

During implementation, never use the Stitch website, Stitch MCP, screenshots of
Stitch, external browser retrieval, Computer Use, or raw Stitch bundles. After
implementation, localhost browser debugging and review of the local renderer are
allowed for runtime and visual verification. Browser output is never product or
design authority.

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

The one complete current-surface normalized Stitch HTML read is separate reference
context and does not count toward this renderer-source budget.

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

## Interactive-looking controls

When the approved Stitch composition presents an interactive-looking radio
choice, selectable card, checkbox, disclosure, or segmented choice, do not render
it as decorative-only UI.

When the approved UX supports that choice:

- implement accessible renderer-local selection semantics;
- make the whole choice card usable when appropriate;
- keep selection renderer-local and do not dispatch a destructive or business
  action merely from selection unless the UX explicitly requires immediate action;
- dispatch the existing approved intent from the confirmation action; and
- do not invent a backend intent solely to represent selection.

When the approved UX does not support the apparent interaction, follow the UX
authority and do not invent behavior because prototype Stitch code appears
interactive.

## Implementation sequence

1. Load compact context for exactly one owner-approved target.
2. Read the complete normalized approved Stitch HTML for that target exactly once.
3. Map the target onto existing primitives, feature/controller and mock service.
4. Implement and run only target surface/component tests while iterating, e.g.:

   `npm run test:run -- src/features/<feature>/<target>.test.tsx`

5. Use localhost visual/runtime review for the current implemented surface when it
   is useful; do not treat browser output as authority.
6. For a multi-surface batch, repeat steps 1–5 in numerical/requested order without
   preloading future surfaces. After the final surface passes its focused tests,
   run the full gate once:

   `npm run typecheck`

   `npm run test:run`

   `npm run build`

7. Record actual results and stop at the requested surface or batch boundary.

Run the full gate before the final surface only when shared infrastructure changes.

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
