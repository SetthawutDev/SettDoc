# Implementation Reference Policy

## Goal

Use owner-approved Stitch HTML as a local, text-only implementation reference so Codex does not need Stitch access or image access during frontend implementation.

## Required authority order

When sources disagree:

1. UI Structure determines the approved surface.
2. UI Specification determines visible product behavior and wording.
3. User Flow determines interaction behavior and outcomes.
4. `design/DESIGN.md` determines shared production visual/interaction grammar.
5. Approved Stitch HTML determines surface-specific visual composition.
6. Prototype inline JavaScript and mock data have no product authority.

## Hard implementation boundaries

Codex must not use during normal implementation:

- Stitch MCP
- Stitch website
- screenshots
- downloaded generated images
- Computer Use
- browser automation for UI reference

Codex may use:

- local approved Stitch HTML
- `stitch_reference.rb context UI-N`
- approved local UX sources
- `design/DESIGN.md`
- renderer code/tests
- approved Integration-owned shared contracts

## HTML safety rule

The Stitch export is generated prototype code.

Do not directly port:

- inline demo JavaScript
- mock backend behavior
- CDN setup
- duplicated page-local design systems
- internal/debug/developer terms
- hardcoded project/file/version data
- inferred IPC or API calls

## Backend integration rule

Use the HTML to discover what the UI needs to display or invoke.

Do not use HTML to finalize command names, event names, API shapes, error schemas, IPC channels, or backend data structures.

Frontend integration should remain:

```text
React UI
→ feature/controller hook
→ renderer-side service / engine-client
→ approved typed desktop API
→ secure preload/IPC
→ Engine
```

When a required contract is absent, record the frontend requirement and hand it to Integration. Do not invent the shared contract inside Group 1.

## Cost-control rule

Per implementation task, load only:

```text
permanent frontend rules
+ implementation workflow
+ target UX context
+ DESIGN shared contract
+ stitch_reference context UI-N
+ relevant existing components
+ relevant tests
```

Never preload future surfaces.
