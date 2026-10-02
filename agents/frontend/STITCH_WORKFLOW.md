# DocNest — Stitch Runtime Workflow

## Purpose

This is the **normal-path runtime procedure** for Stitch.

Read it once when a Stitch run starts.

Do not reread it before every surface.

Failure, resume, retry, stranded-candidate, and quota handling live in:

`agents/frontend/STITCH_RECOVERY.md`

Calibration-specific procedure lives in:

`agents/frontend/STITCH_CALIBRATION.md`

Automatic Mode must not load the calibration file.

---

## 1. Core Invariants

1. Use Stitch MCP only.
2. Generate exactly one numbered DocNest surface per Stitch request.
3. Archive the exact prompt before sending it.
4. Persist returned identifiers/status immediately.
5. Generation and project publication are separate.
6. Publication delay alone is non-blocking.
7. Never generate a duplicate merely because publication is delayed.
8. The owner performs all visual review manually.

Do not use Computer Use, browser automation, screenshots, downloaded images, or GUI navigation for Stitch work.

---

## 2. Required Runtime Inputs

At run start, use:

- `agents/frontend/AGENTS.md`
- `agents/frontend/ux-source-map.yaml`
- `design/DESIGN.md`
- `agents/frontend/stitch-run-state.yaml`

For Automatic Mode, `design/DESIGN.md` should be `OWNER APPROVED` unless the owner explicitly authorizes otherwise.

Use the source router:

`agents/frontend/tools/ux_context.rb`

instead of dumping `ux-source-map.yaml` into model context.

At run start:

```bash
ruby agents/frontend/tools/ux_context.rb --validate
ruby agents/frontend/tools/ux_context.rb --shared <first-ui>
```

Use the shared portion once for the whole run.

For each later surface:

```bash
ruby agents/frontend/tools/ux_context.rb <ui-id>
```

Use `--secondary` only when the primary mapped sources leave a real ambiguity.

Do not preload mapped sources for future surfaces.

---

## 3. Run State

`agents/frontend/stitch-run-state.yaml` is the operational resume authority.

Persist at minimum:

```yaml
project:
  name: null
  id: null
  design_system_id: null

run:
  mode: automatic
  requested_surfaces: []
  current_surface: null
  next_surface: null
  status: idle

sources:
  user_flow_version: null
  ui_specification_version: null

design:
  status: null

surfaces:
  UI-04:
    prompt_path: null
    prompt_version: null
    candidate_id: null
    generation_id: null
    screen_id: null
    generation: not_started
    publication: unknown
    owner: pending
```

Allowed generation states:

- `not_started`
- `generating`
- `usable`
- `pending`
- `stranded`
- `failed`

Allowed publication states:

- `unknown`
- `published`
- `delayed`

Do not rely on chat memory for IDs.

Do not hardcode a Stitch project ID in this workflow. Use the current run state.

---

## 4. Run Initialization — Once

At the start of a new run:

1. verify `dev/frontend`
2. read `AGENTS.md` and this workflow once
3. read run state
4. confirm the current Stitch project ID from run state
5. confirm `DESIGN.md` status
6. confirm required local source versions once
7. load source-map `run_context` once
8. determine the first genuinely incomplete requested surface

Avoid normal-path calls to:

- Stitch `get_project`
- design-system listing/discovery
- broad project/screen discovery

when the required project/design-system IDs already exist in run state.

Use lightweight status/lookup calls only when they are genuinely required by the available Stitch MCP contract.

---

## 5. Lazy Surface Loop

Process requested surfaces sequentially.

For each target surface:

1. use `ux_context.rb <ui-id>` to resolve only that surface
2. consume only the helper's mapped local source output
3. read secondary clarification sources only if a real ambiguity remains
4. combine target requirements with the already-loaded shared context and `DESIGN.md`
5. construct a compressed Stitch brief
6. archive the exact prompt under the next unused version
7. set the surface to `generation: generating`
8. call Stitch MCP exactly once for that generation request
9. preserve all returned IDs/status immediately
10. classify the result
11. persist run state
12. only when the current surface reaches `generation: usable`, load the next surface

**Never load or draft UI-N+1 before UI-N is usable.**

---

## 6. Prompt Construction

A normal Stitch prompt should contain only:

```text
Create exactly one DocNest macOS UI surface named
"<UI-ID> — <Surface Name>".

Surface type:
<type>

Purpose:
<concise goal>

Context:
<entry/return relationship>

Visible UI:
<surface-specific visible content and controls>

Interaction:
<surface-specific actions, validation and flow>

Important states:
<only states that materially affect this surface>

Constraints:
<surface-specific safety/accessibility requirements>

Presentation:
Use the supplied approved DocNest design system and preserve its shared
shell/component/interaction grammar. Determine exact surface-specific layout.

Do not create another numbered surface.
Do not invent unsupported functionality.
Do not expose internal Engine/developer UI.
```

Do not repeat the full contents of `DESIGN.md`.

If Stitch accepts an approved design-system asset/ID, pass it directly and keep the prompt focused on surface-specific intent.

Do not paste raw UI Specification, User Flow, SRS, DFD, or technical documents.

---

## 7. Generation Classification

Use only Stitch MCP result/status information.

### Usable

When MCP reports a completed/usable screen or returns a usable screen identifier/resource:

```yaml
generation: usable
```

Persist:

- candidate ID if returned
- generation/session ID if returned
- screen ID if returned
- project ID
- publication status if directly known

Do not download or inspect visual output.

### Publication

If publication status is directly known:

```yaml
publication: published
```

or:

```yaml
publication: delayed
```

If it is not directly knowable without an unnecessary heavyweight lookup:

```yaml
publication: unknown
```

Do not perform expensive project discovery solely to convert `unknown` into `published`.

A usable generation may advance the automatic sequence regardless of `published`, `delayed`, or `unknown`.

### Unresolved / Failed

If generation is unresolved or explicitly failed, persist current IDs/status and switch to `STITCH_RECOVERY.md`.

Do not improvise retries in the normal path.

---

## 8. Prompt/Source Verification

Codex verifies **inputs**, not visual output.

Before sending, verify:

- correct UI ID/name/type
- mapped sources were used
- required visible behavior is represented
- no unsupported functionality was invented
- internal Engine/developer terminology was not introduced
- shared `DESIGN.md` contract is referenced
- exact prompt was archived before sending

After generation, record operational status only.

The owner visually evaluates the generated UI in Stitch.

---

## 9. Automatic Mode

Automatic Mode requires explicit owner authorization.

Normal loop:

```text
initialize once
→ load UI-N only
→ archive prompt
→ generate UI-N
→ persist IDs/status
→ generation usable?
   yes → UI-N+1
   no  → recovery/stop
→ stop after final requested UI
```

Do not read:

- `STITCH_CALIBRATION.md`
- historical prompts for completed surfaces
- unrelated source-map entries
- future surface source sections

unless the current task specifically requires them.

Stop Automatic Mode for:

- missing required mapped source
- material source conflict
- unresolved/failed generation
- quota/rate-limit condition
- owner stop instruction
- final requested surface completed

Publication delay alone is not a stop condition.

---

## 10. Single-Surface and Revision Runs

For a single surface, run the same lazy loop for only that surface, persist state, then stop.

For a revision:

- target only the requested surface
- use its mapped sources plus `DESIGN.md`
- preserve earlier prompt versions
- create the next prompt version
- do not redesign unrelated surfaces
- keep owner approval pending for the new candidate until explicitly reviewed

If the revision involves an uncertain prior generation or duplicate risk, use `STITCH_RECOVERY.md`.

---

## 11. End-of-Run Report

Report compactly:

- Stitch project ID/name
- each requested UI ID/name
- archived prompt path/version
- candidate/generation/screen IDs returned
- generation status
- publication status
- owner status
- blocker, if any

Do not include full prompts or source excerpts unless requested.

---

## Final Rule

**Read once, route narrowly, generate one surface, persist state, then move forward. Candidate generation is primary; publication is secondary; owner visual review is external to Codex.**
