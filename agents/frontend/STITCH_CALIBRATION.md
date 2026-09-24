# DocNest — Stitch Calibration Workflow

## Purpose

Use this file only while calibrating DocNest's shared visual/interaction system.

**Do not read this file during normal Automatic Mode.**

Calibration exists to:

1. test Codex → Stitch prompt quality
2. establish/refine `design/DESIGN.md`
3. obtain explicit owner approval for the shared design baseline

Normal generation mechanics are defined in `STITCH_WORKFLOW.md`.
Failure/resume mechanics are defined in `STITCH_RECOVERY.md`.

---

## 1. Prompt Archive

Before every calibration generation:

1. choose the next unused prompt version
2. save the exact prompt under:
   `agents/frontend/stitch-prompts/<UI-ID-Surface-Name>/vN.md`
3. send exactly the archived prompt body
4. never rewrite the historical body after sending

Metadata may be updated later.

The owner reviews generated UI manually in Stitch. Codex does not download or visually inspect screenshots/images.

---

## 2. Calibration Loop

For each owner-selected calibration surface:

```text
mapped local sources
+ shared run context
+ current DESIGN.md
→ compressed prompt
→ archive prompt
→ Stitch MCP
→ persist operational state
→ owner visual review
```

If the owner requests revision:

- preserve the prior prompt
- determine whether the issue is:
  - prompt wording
  - source interpretation
  - shared design-system rule
- create the next prompt version
- do not change approved product behavior merely to improve appearance

---

## 3. DESIGN.md

`design/DESIGN.md` records reusable shared design decisions.

Statuses:

- `CALIBRATION DRAFT`
- `CALIBRATION VERIFIED`
- `OWNER APPROVED`

Do not mark `OWNER APPROVED` unless the owner explicitly approves the design baseline.

Capture reusable design intent and component/interaction grammar, not accidental generated geometry.

Product behavior remains controlled by UI Structure, UI Specification, User Flow, and `ux-source-map.yaml`.

---

## 4. Owner Approval

A generated surface becomes design-authoritative only when the owner explicitly approves it.

Do not infer approval from:

- successful generation
- publication
- prompt/source validation
- lack of feedback

When the owner approves a calibration surface:

- update its run-state `owner` field
- update prompt metadata if maintained
- refine `DESIGN.md` only with reusable decisions the owner intends to preserve

---

## 5. Full-Automation Gate

Automatic Mode may begin only when:

- `AGENTS.md` is accepted
- `STITCH_WORKFLOW.md` is accepted
- `ux-source-map.yaml` is valid
- prompt archiving works
- run-state persistence works
- the owner-approved calibration set is complete
- `design/DESIGN.md` is explicitly `OWNER APPROVED`

Once calibration is complete:

- keep this file for future redesign/recalibration
- do not load it during ordinary Automatic Mode
- automatic prompts continue to be archived under the same prompt-history structure

---

## Final Calibration Rule

**Archive first, generate second, owner reviews third, codify only approved reusable design decisions.**
