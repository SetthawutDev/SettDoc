# DocNest — Stitch Recovery Workflow

## Purpose

Read this file **only when the normal Stitch runtime cannot continue safely**.

Use it for:

- interrupted runs
- unresolved generation
- explicit Stitch failure
- delayed/pending reconciliation
- stranded candidates
- explicitly authorized retries
- quota/rate-limit interruption
- uncertainty about whether a surface already exists

Do not read this file during an ordinary successful Automatic Mode surface loop.

All Stitch operations remain Stitch MCP only. Never fall back to Computer Use, browser automation, screenshots, downloaded images, or GUI navigation.

---

## 1. First Rule: Prevent Duplicates

Before any retry/replacement request:

1. read `stitch-run-state.yaml`
2. inspect known candidate/generation/screen IDs through Stitch MCP when supported
3. determine whether a usable screen already exists
4. reuse the existing Stitch project from run state

Never regenerate solely because:

- project publication is slow
- the CLI/session restarted
- a prior run ended after generation
- publication status is unknown
- a screen appeared after the previous session ended

---

## 2. Publication Delay

Generation and publication are separate.

If generation is usable but publication is not confirmed:

```yaml
generation: usable
publication: delayed
```

or, when status cannot be determined efficiently:

```yaml
generation: usable
publication: unknown
```

Do not:

- regenerate
- create another Stitch project
- stop Automatic Mode solely for this reason
- use GUI/browser tools to inspect publication

Publication may be reconciled later if a lightweight MCP lookup is available and useful.

---

## 3. Generation Pending

Use delayed checks only when Stitch MCP reports that generation itself is still in progress and no usable screen/resource exists.

Bounded window:

1. wait about 2 minutes
2. inspect the same generation through Stitch MCP
3. if still generating, wait about 1 minute
4. inspect again
5. if still generating, wait about 1 minute
6. perform one final inspection

At most three delayed checks after the initial result.

If generation becomes usable, persist state and return to the normal workflow.

If still unresolved:

```yaml
generation: pending
```

Preserve all identifiers and stop the current run.

Do not submit a replacement automatically.

---

## 4. Stranded Generation

On a later reconciliation, if a previously `pending` generation is still unusable:

```yaml
generation: stranded
```

Stop polling it indefinitely.

Preserve identifiers.

A replacement generation requires explicit owner authorization.

---

## 5. Explicit Stitch Failure

If Stitch explicitly reports generation failure:

```yaml
generation: failed
```

Preserve the project/generation IDs and error.

Stop.

Do not automatically:

- retry repeatedly
- create a replacement project
- create a duplicate surface

An owner may authorize one replacement attempt. When authorized:

1. keep the failed prompt file unchanged
2. create the next prompt version
3. if the failure was infrastructural rather than prompt/design-related, copy the exact prior prompt body unchanged
4. mark metadata as a retry/replacement
5. submit once through the same Stitch project unless the owner explicitly requested a fresh project

---

## 6. Resume / Reconciliation

When resuming an uncertain run:

1. read `AGENTS.md`
2. read `STITCH_WORKFLOW.md`
3. read this recovery file
4. read `stitch-run-state.yaml`
5. inspect only known incomplete/uncertain surface IDs
6. do not reload sources for already completed surfaces

For each uncertain surface:

- usable → persist `generation: usable`; do not regenerate
- still generating → apply bounded pending rules
- previously pending and still unusable → `stranded`
- explicit failure → `failed`
- publication newly confirmed → update publication/screen ID only

Then continue from the first genuinely incomplete surface if the active run mode allows it.

---

## 7. Deleted / Replaced Stitch Project

If the owner intentionally deleted the active Stitch project:

- do not reuse its project ID
- preserve historical prompt files
- reset only active runtime IDs/state
- create a new project through Stitch MCP only
- set fresh candidates to `owner: pending`

Do not carry owner approval from old generated candidates onto new candidates automatically.

---

## 8. Quota / Rate Limit

If Stitch, Codex, or another required service reports a quota/rate-limit condition:

- stop repeated requests
- preserve state
- do not create another project
- do not generate duplicates

Report:

- last usable surface
- interrupted surface
- known IDs
- next incomplete surface
- actual quota/rate-limit error

On resume, reconcile known IDs before generating anything new.

---

## 9. Source / Design Change During an Interrupted Run

If approved source versions or `DESIGN.md` change while a run is interrupted:

- do not silently continue using an already-drafted unsent prompt
- re-resolve the current incomplete surface
- create a new prompt version when the material change affects the prompt
- preserve historical prompts
- do not regenerate already usable surfaces unless the owner explicitly requests revision

---

## Final Recovery Rule

**Reconcile before retrying. Preserve IDs. Never use publication uncertainty as evidence of generation failure. Never create a duplicate without a confirmed need and explicit authorization when replacement is required.**
