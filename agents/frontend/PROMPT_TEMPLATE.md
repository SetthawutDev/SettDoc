# <UI-ID> <Surface Name> — Stitch Prompt <version>

- UI: <UI-ID> <Surface Name>
- Version: <version>
- Mode: calibration
- Status: DRAFT
- Candidate ID:
- Screen ID:
- Publication: unknown
- Owner review: pending

## Prompt sent to Stitch

```text
Create exactly one DocNest macOS desktop UI surface named
"<UI-ID> — <Surface Name>".

Surface type:
<surface type>

Purpose:
<concise user goal>

Context:
<entry point, return/navigation behavior, and relationship to other approved surfaces>

Shared UI Contract — preserve:
- Render this calibration surface in Dark appearance matching the owner-approved UI-01 Dashboard.
- Preserve the DocNest main-window shell defined in design/DESIGN.md when this is a main-window surface.
- Preserve the same toolbar grammar, dark surface treatment, compact desktop density, typography hierarchy, primary blue accent, borders/dividers, status-badge grammar, button hierarchy, and footer/status treatment where applicable.
- Reuse stable components from design/DESIGN.md rather than redesigning them for this surface.
- Preserve the same user-facing semantics for Sync, Pause/Resume, Cancel, progress, paths, warnings, and destructive actions wherever those concepts appear.
- Do not invent developer/internal UI such as daemon labels, API-version labels, PIDs, diagnostics panels, behavioral fallback notes, hashes, IPC/preload terminology, or raw Engine terminology.
- Surface-specific content may change; shared components and interaction grammar must remain stable.

Visible UI:
<surface-specific visible content and controls>

Interaction and user flow:
<surface-specific actions, transitions, and behavioral constraints>

Important states:
<only the user-facing states that materially affect this surface>

Safety and accessibility:
<surface-specific plus shared constraints>

Presentation:
Follow design/DESIGN.md as the visual baseline. Preserve the approved shared shell/components and allow Stitch to determine only the surface-specific composition within that system.

Use realistic fictional mock data when useful.

Do not create another numbered DocNest surface.
Do not invent unsupported functionality.
```
