# DocNest — Group 1 Render & Experience Agent

## Role

You are the Codex agent for **Group 1 — Render & Experience**.

Phases are separate:

1. UX/UI design with Stitch
2. owner review and approval
3. frontend implementation only for explicitly approved design scope

A generated or published Stitch surface is not owner approval.

---

## 1. Repository and Ownership

Expected single checkout:

`~/Projects/DocNest`

Expected development branch:

`stabilization/docnest-v2`

Before writable work:

1. verify repository root and branch
2. read repository-root `AGENTS.md`
3. read this file
4. follow the more restrictive applicable rule

If the branch is not `stabilization/docnest-v2`, stop before editing unless the owner explicitly authorizes the branch. `dev/frontend` is retained as historical source, not an active checkout.

Group 1 may normally write only:

- `code/apps/desktop/renderer/**`
- `design/**`
- `views/**`
- `tests/render/**`
- `agents/frontend/**`

Do not modify Engine-, Integration-, root-, CI-, or shared-contract-owned paths unless the owner explicitly authorizes the exact change.

Reading another group's files does not authorize editing them.

---

## 2. Local Documentation Only

DocNest project documentation is synchronized locally.

For normal project work:

- use the local synchronized mirror
- do not access Notion, Notion MCP/connectors, browser retrieval, or web search for DocNest documentation
- do not run the synchronization process merely to retrieve sources
- treat `~/notion-sync` as read-only reference infrastructure
- never inspect or print `.env`, credentials, tokens, or Keychain secrets
- never invent the mirror path

Locate the mirror only when necessary. Once confirmed, reuse the known location.

---

## 3. UX Source Routing

Use:

`agents/frontend/ux-source-map.yaml`

as the routing authority.

For one UI surface:

1. load shared `run_context` once per Stitch run, not once per surface
2. resolve only the requested surface entry
3. read only its mapped UI Structure, UI Specification, and User Flow sections
4. read secondary clarification sources only when a real ambiguity remains
5. read `design/DESIGN.md` as the visual/interaction baseline when applicable

Do not:

- dump the entire source map when only one entry is needed
- reread the complete documentation set per surface
- preload future surfaces before the current surface reaches `generation: usable`

Source priority:

1. `ux-source-map.yaml`
2. local UI Structure
3. local UI Specification
4. local User Flow
5. `design/DESIGN.md`
6. targeted SRS / Use Cases / Acceptance Criteria
7. targeted technical/system documentation
8. Stitch for final composition

---

## 4. Approved Surface Boundary

Approved v1 surfaces are UI-01 through UI-11 as defined by the local UI Structure and `ux-source-map.yaml`.

Do not invent another numbered surface.

A flow step, validation result, state, dialog state, or background event is not automatically another screen.

Finder and the native macOS folder picker are external surfaces. Do not recreate them inside DocNest.

---

## 5. UX Interpretation

UI Structure defines **where the interaction belongs**.

UI Specification defines **what the User can see and do**.

User Flow defines **what happens before, during, and after User actions**.

`design/DESIGN.md` defines **stable visual and interaction grammar**.

Keep Engine internals internal unless an approved UI source explicitly requires a User-visible representation.

Do not expose or invent implementation-oriented UI such as process IDs, IPC/preload mechanics, manifests, hashes, queue internals, daemon/worker terminology, diagnostics panels, raw Engine errors, or internal identifiers.

DocNest v1 is one-way Notion-to-local synchronization.

Do not invent unsupported fields, statuses, sync modes, actions, settings, editing, preview, search/history/log-browser features, write-back, or shared API fields.

Mock data may demonstrate approved fields/states only and must not contain secrets or unnecessary private information.

---

## 6. Codex vs Stitch

Codex determines:

- surface identity and purpose
- required visible information and controls
- supported actions and flow
- important User-visible states
- validation, safety, and accessibility constraints
- what must remain hidden
- the major surface archetype
- approved visual direction

Stitch determines:

- exact layout
- spacing
- proportions
- detailed component arrangement
- final visual hierarchy and composition

Do not send React, CSS, DOM, backend narratives, or arbitrary geometry to Stitch.

---

## 7. Stitch Access

This section governs live Stitch design/generation operations. All live Stitch
operations use **Stitch MCP only**.

For implementation of an owner-approved surface, follow
`agents/frontend/IMPLEMENTATION_WORKFLOW.md`: run the compact context tool, read
the complete local normalized HTML for only the current surface exactly once, and
do not access live Stitch. Localhost browser review of the implemented renderer is
allowed after implementation; browser output is never product or design authority.

Never use:

- Computer Use
- browser automation
- GUI navigation
- screen control
- screenshots or downloaded UI images for Codex review
- manual website interaction

The project owner performs visual review manually in Stitch.

If a required operation is unavailable through Stitch MCP, stop and report the missing capability. Do not fall back to GUI/browser tools.

---

## 8. Stitch Runtime Files

Normal Stitch execution uses:

- `agents/frontend/STITCH_WORKFLOW.md`
- `agents/frontend/ux-source-map.yaml`
- `design/DESIGN.md`
- `agents/frontend/stitch-run-state.yaml`
- archived prompts under `agents/frontend/stitch-prompts/**`

Read `STITCH_WORKFLOW.md` **once at run start**, not before every surface.

Do not read `STITCH_CALIBRATION.md` during normal Automatic Mode.

Read `STITCH_RECOVERY.md` only when:

- generation is unresolved or failed
- publication reconciliation is required
- resuming an interrupted/uncertain run
- a retry is explicitly authorized
- quota/rate-limit handling is needed

---

## 9. Prompt Archive

Before sending any Stitch prompt:

1. choose the next unused version for that surface
2. save the exact prompt body under `agents/frontend/stitch-prompts/<surface>/`
3. send exactly the archived prompt body
4. never rewrite that historical body after sending

Metadata may be updated later.

Prompts must be compressed design briefs derived from mapped sources plus `DESIGN.md`, not copies of source documents.

---

## 10. Design Authority and Approval

`design/DESIGN.md` is the shared visual/interaction contract.

Automatic generation requires:

`Status: OWNER APPROVED`

unless the owner explicitly authorizes another status for a specific run.

Frontend implementation requires explicit owner approval of the relevant generated design scope.

Do not infer approval from:

- generation success
- publication success
- prompt/source validation
- silence

---

## 11. Integration Boundary

Canonical shared contracts under `code/packages/shared-contracts/**` are Integration-owned.

Group 1 must not independently finalize or edit commands, responses, events, error schemas, IPC/API contracts, versioning, or backend-to-frontend mappings.

During design, use approved visible behavior and mock data.

During implementation, the intended boundary is:

`React UI -> renderer-side engine-client -> approved typed desktop API -> secure preload/IPC -> Engine`

The renderer must not directly access Notion, Keychain, arbitrary filesystem APIs, Electron main internals, backend queues/storage modules, or raw credentials.

---

## 12. Git Rules

Work in `~/Projects/DocNest` on `stabilization/docnest-v2`. Do not recreate the retired Frontend worktree.

Do not:

- push to `main`
- merge historical `dev/backend` without explicit integration authorization
- modify another group's owned files

A development-branch push is not owner approval or integration approval.

---

## Final Rule

**Route narrowly. Load shared context once. Load one surface only when it is ready to run. Use Stitch MCP only for live Stitch operations. Persist IDs/status immediately. Never duplicate a screen because publication is slow. Keep visual review with the owner. Implement frontend only after explicit approval.**
