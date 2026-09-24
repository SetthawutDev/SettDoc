# Codex Task — DocNest Automatic UI-04 → UI-11

Continue DocNest UX/UI work in **Automatic Mode**.

The calibration surfaces UI-01, UI-02 and UI-03 have been owner-approved.

Generate only:

`UI-04` through `UI-11`

in numerical order, one Stitch request per numbered surface.

Do not implement frontend code.
Do not commit or push.

## Runtime authorities

Confirm branch `dev/frontend`.

Read once at run start:

1. root `AGENTS.md`
2. `agents/frontend/AGENTS.md`
3. `agents/frontend/STITCH_WORKFLOW.md`
4. `agents/frontend/stitch-run-state.yaml`
5. `design/DESIGN.md`

Do **not** read `STITCH_CALIBRATION.md` during this run.

Read `STITCH_RECOVERY.md` only if the normal workflow cannot continue safely.

Use local synchronized DocNest sources only.

## Automatic-mode gate

Before generating anything, confirm:

- `design/DESIGN.md` is `OWNER APPROVED`
- the current Stitch project ID exists in `stitch-run-state.yaml`
- UI-01, UI-02 and UI-03 are recorded as owner-approved
- the source router validates:

```bash
ruby agents/frontend/tools/ux_context.rb --validate
```

If any gate fails, stop and report it.

Do not rediscover the Stitch project or design system when their IDs already exist in run state.

## Source loading

Load shared UX context exactly once:

```bash
ruby agents/frontend/tools/ux_context.rb --shared UI-04
```

Use the shared portion from that output for the entire run.

For every later surface, load only its target context:

```bash
ruby agents/frontend/tools/ux_context.rb UI-05
ruby agents/frontend/tools/ux_context.rb UI-06
...
ruby agents/frontend/tools/ux_context.rb UI-11
```

Do not print or reread the entire `ux-source-map.yaml`.

Do not preload future surfaces.

Load UI-N+1 only after UI-N reaches `generation: usable`.

Use `--secondary` only when the primary mapped sources leave a real ambiguity that the mapped secondary clarification is intended to resolve.

## Per-surface loop

For each UI from UI-04 through UI-11:

1. load only that surface's routed context
2. combine it with the already-loaded shared context and `DESIGN.md`
3. build a concise Stitch brief using the structure in `STITCH_WORKFLOW.md`
4. do not repeat the full contents of `DESIGN.md`
5. archive the exact prompt under the next unused version in `agents/frontend/stitch-prompts/<surface>/`
6. update run state to `generation: generating`
7. send exactly the archived prompt body through Stitch MCP
8. persist returned project/generation/candidate/screen IDs and statuses immediately
9. classify generation/publication according to `STITCH_WORKFLOW.md`
10. if `generation: usable`, continue to the next surface
11. otherwise stop normal progression and follow `STITCH_RECOVERY.md`

Use the existing Stitch project and approved design-system asset/ID from run state when available.

## Tool boundary

Use Stitch MCP only.

Never use:

- Computer Use
- browser automation
- GUI navigation
- screenshots or downloaded generated images
- Notion
- web search

Do not visually inspect generated UI. The owner will review it manually.

Avoid heavyweight Stitch discovery calls when the information is already stored in run state.

Publication status may remain `unknown` if determining it would require an unnecessary heavyweight lookup. A usable generation may still continue.

## Stop

Stop after UI-11 or at the first real workflow blocker.

Do not start frontend implementation.

Report compactly:

- Stitch project ID/name
- UI-04 through UI-11
- prompt path/version
- generation ID
- candidate ID if returned
- screen ID if returned
- generation status
- publication status
- owner status
- any blocker

Do not print full archived prompts or source excerpts in the final report.
