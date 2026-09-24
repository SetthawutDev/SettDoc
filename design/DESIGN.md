---
name: DocNest Desktop Dark
status: OWNER APPROVED
baseline: Owner-approved UI-01 Dashboard
---

# DocNest Design System

## 1. Purpose and Authority

This file defines the reusable visual language and stable interaction grammar for DocNest.

It is a visual/UX contract for Stitch calibration and later renderer implementation.

It does **not** replace:

- UI Structure
- UI Specification
- User Flow
- `agents/frontend/ux-source-map.yaml`

Those sources define product behavior, screen ownership, actions, validation, states, and navigation.

This file defines what must remain visually and interactionally consistent across those approved surfaces.

---

## 2. Calibration Appearance

During Stitch calibration, render every DocNest surface in the same **Dark appearance** established by the owner-approved UI-01 Dashboard.

Do not alternate individual calibration screens between Light and Dark appearance.

The production application must still support macOS system Light/Dark appearance. The dark-only rule exists so calibration surfaces can be compared consistently.

---

## 3. Product Character

DocNest should feel like a focused macOS utility:

- calm
- trustworthy
- local-first
- compact
- information-forward
- responsive
- desktop-native
- restrained rather than decorative

Avoid:

- generic web-dashboard styling
- developer-console styling
- analytics-dashboard styling
- IDE/editor styling
- excessive visual ornament
- large marketing-style headings
- heavy glass or skeuomorphic effects

The UI should prioritize project state, local files, synchronization actions, and recovery guidance.

---

## 4. Stable Main-Window Shell

UI-01 Dashboard, UI-02 Project Details, and UI-03 Settings are views of **one persistent application shell**.

They must not look like separate applications.

### 4.1 Window chrome

Keep stable across all three main-window views:

- native macOS traffic-light controls
- dark window/background character
- toolbar height and density
- application identity treatment
- compact content margins
- restrained dividers
- low-elevation surface language
- scrolling behavior
- footer/status treatment when present

Do not introduce a permanent sidebar solely for UI-01, UI-02, or UI-03.

### 4.2 Toolbar grammar

Use one stable toolbar structure:

`[window controls] [navigation slot] [surface/context identity] ... [context actions]`

Dashboard:
- no Back control
- Dashboard identity remains clear
- application-level actions occupy the trailing action region

Project Details:
- Back to Dashboard occupies the navigation slot
- selected project identity remains visible
- project-specific actions occupy the trailing action region

Settings:
- Back to Dashboard occupies the same navigation slot
- Settings identity occupies the same title/context region
- settings-level actions use the same trailing action hierarchy

Toolbar content may change. Toolbar grammar must not.

---

## 5. Core Visual Tokens

These values are the current calibration baseline.

They are the single visual-token source for Stitch prompts. Do not introduce parallel token sets elsewhere in this file.

### 5.1 Colors

```yaml
colors:
  window: "#121316"
  chrome: "#18191d"
  surface: "#1f2026"
  surface-hover: "#282a32"

  border: "#2e3138"
  border-active: "#383b44"

  text-primary: "#f0f3f6"
  text-secondary: "#9ca3af"
  text-tertiary: "#6b7280"

  primary: "#2f81f7"
  primary-hover: "#388bfd"
  primary-active: "#236ed8"

  success: "#3fb950"
  attention: "#e3b341"
  error: "#f85149"
```

### 5.2 Semantic color rules

- **Primary blue** — primary actions, active progress, focus/selection emphasis
- **Success green** — Success / synchronized / healthy completed outcome
- **Attention yellow** — Partial Success, conflicts, warnings, attention-required state
- **Error red** — Failed, destructive actions, destructive confirmations
- **Neutral gray** — Paused, Not synced yet, inactive/secondary state

Do not use green for active synchronization. Active synchronization uses the primary blue family.

Every semantic state must include readable text. Never communicate state through color alone.

---

## 6. Typography

Current calibration typography:

```yaml
typography:
  interface:
    family: "Geist"
    body: "13px / 18px"
    body-small: "12px / 16px"
    title-small: "15px / 20px, 600"
    title-medium: "18px / 24px, 600"
    title-large: "24px / 32px, 600"

  data:
    family: "JetBrains Mono"
    standard: "12px / 16px"
    compact: "11px / 14px"
```

### Usage

Use **Geist** for:

- navigation
- headings
- buttons
- settings
- status text
- descriptions
- normal application copy

Use **JetBrains Mono** sparingly for:

- local paths
- timestamps when visually useful
- file metadata
- compact technical-looking values that are already approved for User display

Do not turn normal UI labels into monospace technical UI.

Do not exceed the 24px title scale inside ordinary desktop application views.

---

## 7. Spacing and Shape

Use a compact desktop rhythm:

```yaml
spacing:
  xs: 4px
  sm: 6px
  md: 8px
  lg: 12px
  xl: 16px

radius:
  compact: 4px
  standard: 6px
  overlay: 8px
```

Guidelines:

- favor compact vertical rhythm
- avoid oversized card padding
- avoid large empty web-style sections
- keep dense information readable rather than cramped
- preserve consistent alignment across main-window views

---

## 8. Elevation and Separation

Use tonal layering and low-contrast borders as the main hierarchy mechanism.

### Base

- Window: `#121316`
- Structural chrome: `#18191d`
- Main panels/cards: `#1f2026`
- Hover/highlight: `#282a32`
- Divider/border: `#2e3138`

### Elevation

Main-window content:
- minimal or no drop shadow

Cards/panels:
- primarily separated by surface tone and hairline border

Dialogs/popovers:
- may use a restrained soft shadow
- must remain visually related to the same dark surface family

Avoid prominent floating-card shadows throughout the main application.

---

## 9. Stable Component Contract

When the same component concept appears on multiple surfaces, reuse the same visual and interaction grammar.

### 9.1 Primary button

- primary blue fill
- white/high-contrast text
- compact desktop height
- consistent focus, hover, active, and disabled treatment

Use only for the most important action in the local context.

Do not make every action primary.

### 9.2 Secondary button

- neutral/dark treatment
- low-contrast border or ghost style
- lower emphasis than the primary action

### 9.3 Destructive button

- destructive red treatment
- visually separated from normal actions
- never the implicit default action

### 9.4 Status badge

Use one compact badge grammar for:

- Not synced yet
- Queued
- Syncing
- Success
- Partial Success
- Failed
- Paused
- Conflict needs attention
- Offline
- Storage Unavailable

Requirements:

- readable status text
- semantic color
- compact footprint
- consistent radius/padding
- no icon-only status

### 9.5 Section / panel

Use one stable panel grammar:

- dark surface
- subtle border
- compact heading
- consistent inner spacing
- minimal elevation

Do not invent a different panel style per surface.

### 9.6 Path row

Use one consistent pattern for local paths:

- path text can truncate visually
- complete value remains available through approved interaction
- Copy Path uses the same utility-action treatment
- Open Folder / Reveal in Finder uses the same Finder-action treatment

### 9.7 Progress block

Known total:
- determinate progress
- completed / total
- current stage when approved

Unknown total:
- indeterminate progress
- `Discovering pages…`

Active synchronization uses the primary blue family.

Do not fabricate percentages.

### 9.8 Warning / attention row

Use one stable attention pattern:

- concise readable problem
- affected scope
- recovery action when approved
- retain last valid information

Do not replace normal application content with a diagnostics panel.

### 9.9 File tree

Used where approved, especially UI-02.

- compact row density
- clear disclosure controls
- visible hierarchy indentation
- filename/folder text remains primary
- reveal/open actions hand off to Finder

The tree is a local mirror browser, not an editor, preview, search system, or live Notion navigator.

### 9.10 Settings group

Use one stable structure:

`[section title]`
`[current value/state]`
`[short explanation when needed]`
`[approved action]`

Settings should read as configuration UI, not a developer console.

### 9.11 Dialog

All DocNest dialogs share:

- dark surface family
- compact title hierarchy
- clear affected object/context
- concise explanation
- safe default
- stable primary/secondary/destructive action ordering

Do not turn decision dialogs into full pages.

---

## 10. Stable Action Hierarchy

Across DocNest:

1. **Primary task action**
2. **Normal secondary actions**
3. **Compact utility actions**
4. **Destructive actions separated from normal actions**

Examples:

- Sync may be primary when synchronization is the main task.
- Open Folder / Copy Path are utility actions.
- Remove Project is destructive.
- Retry appears only for an actionable failure.
- Review Conflict appears only for unresolved conflict state.

Do not invent contextual actions that are not approved by the UI Specification or User Flow.

---

## 11. Stable Status Semantics

Use the canonical User-facing vocabulary.

### Synchronization / outcome

- Not synced yet
- Queued
- Syncing
- Discovering pages…
- Canceling…
- Success
- Partial Success
- Failed

### Operating condition

- Paused
- Conflict needs attention
- Offline
- Storage Unavailable

### Connection / background

- Connected
- Disconnected
- Running
- Paused
- Unable to Start

A latest completed run outcome and a current operating condition may coexist.

Example:

`Success` + `Offline`

Do not replace the previous valid run outcome merely because the current operating condition changed.

---

## 12. Stable User-Flow Conventions

### Dashboard → Project Details

`Dashboard → select/open project → Project Details → Back to Dashboard`

Project Details remains inside the same main application window.

### Dashboard → Settings

`Dashboard → Settings → Back to Dashboard`

Settings remains inside the same main application window.

### Detailed Progress

UI-05 is an optional independent utility window.

Opening or closing it does not:

- navigate away from the owning project
- start a duplicate sync
- cancel synchronization

### Finder

Open Folder / Reveal in Finder hands off to Finder.

Do not recreate Finder inside DocNest.

### Folder picker

Storage selection uses the native macOS folder picker.

Do not recreate the picker inside DocNest.

### Dialogs

UI-04 and UI-06 through UI-10 are contextual modal/decision surfaces.

They do not become independent navigation destinations.

---

## 13. Stable Behavioral Semantics

### Sync

Manual sync modes are always:

- Incremental
- Refresh Hierarchy
- Full

Do not rename the modes per surface.

### Pause / Resume

Pause controls future automatic synchronization.

Pause does **not** cancel an active run.

### Cancel

Cancel affects the current active cancelable run.

Cancel is not interchangeable with Pause.

### Closing

Closing UI-05 closes only that window.

Closing the main window hides the window while eligible background work may continue.

Closing is not Quit.

### Quit

Only explicit Quit opens UI-10.

---

## 14. Information Priority by Main Surface

### UI-01 Dashboard

Primary:
- configured projects
- current project condition
- primary sync action

Secondary:
- last sync
- project progress
- project utilities

Exceptional:
- conflict/offline/storage/failure recovery

### UI-02 Project Details

Primary:
- selected project identity
- local mirror location
- local file hierarchy

Secondary:
- current/latest sync information
- page counts/progress

Utility:
- Sync
- Copy Path
- Open Folder
- View Progress

Exceptional:
- concise error/retry
- conflict review

Danger:
- Remove Project

UI-02 is not a diagnostics console or run-history browser.

### UI-03 Settings

Primary:
- current configuration
- clear User actions

Secondary:
- concise explanation/state

Exceptional:
- failure/recovery feedback

Never primary:
- implementation details
- background-process details
- internal IDs
- API metadata
- diagnostic information

---

## 15. Forbidden / Out-of-Scope UI

Do not introduce:

- permanent navigation sidebar for UI-01/UI-02/UI-03
- document editor
- Markdown preview
- search
- Quick Open
- command palette
- tags/collections UI
- recents browser
- multi-pane editor workspace
- context/meta inspector pane
- synchronization history browser
- logs viewer
- analytics dashboard
- developer options
- diagnostics panel
- `Inspect Diagnostics`
- daemon/worker labels
- API-version labels
- PIDs/process IDs
- hashes/manifests
- IPC/preload terminology
- database/internal workspace IDs
- behavioral fallback/debug notes
- merge editor
- unsaved-buffer concepts
- Notion write-back

If a technical condition matters to the User, translate it into approved product vocabulary and a concise recovery action.

---

## 16. Stitch Prompt Contract

Every Stitch prompt created after this file exists must include a section named:

`Shared UI Contract — preserve`

That section must explicitly require Stitch to:

- render calibration screens in the approved Dark appearance
- preserve the shared main-window shell where applicable
- preserve toolbar grammar
- reuse the component contract from this document
- preserve canonical status vocabulary
- preserve stable Sync / Pause / Cancel semantics
- preserve stable path/progress/warning treatment
- avoid developer/internal UI
- avoid unsupported features
- vary only the surface-specific content and composition

Do not rely on the phrase `same visual language` by itself.

---

## 17. Calibration Status

Current calibration baseline:

- UI-01 Dashboard — previous cycle approved as visual direction reference

The previous Stitch project was intentionally deleted before the fresh calibration cycle.

The new cycle must regenerate and review:

- UI-01 Dashboard
- UI-02 Project Details
- UI-03 Settings

Keep this file as:

`Status: CALIBRATION DRAFT`

until the owner explicitly approves the regenerated calibration set.

Only then change the status to:

`Status: OWNER APPROVED`

and allow full automatic generation for the remaining surfaces.
