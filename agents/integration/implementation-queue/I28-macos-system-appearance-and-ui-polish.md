# I28 — macOS System Appearance and UI Polish

## Preflight

Before editing:

```bash
git status
git branch --show-current
git pull --ff-only origin main
```

Confirm:

- I27 is complete.
- branch is `main`.
- working tree is clean.
- I27 lifecycle tests pass.

Read:

```text
AGENTS.md
agents/integration/AGENTS.md
design/DESIGN.md
agents/frontend/implementation-context.yaml
```

I28 was prepared before I27 executed.

Therefore:

```text
current code after I27
> assumptions in this prompt
```

Inspect the actual post-I27:

- Electron window configuration;
- production renderer root;
- shared theme tokens;
- MainWindowShell;
- production dialogs/surfaces;
- Detailed Progress;
- native Menu Bar;
- UI-10 lifecycle integration.

If polishing requires changing established lifecycle or core product behavior:

```text
NEEDS_REVIEW
```

---

# Goal

Make DocNest visually and behaviorally consistent with macOS system appearance.

Production must:

```text
follow macOS Light/Dark appearance
→ update when system appearance changes
→ preserve DocNest semantic colors
→ use native window chrome correctly
→ remain readable and accessible
```

There is no manual DocNest theme setting.

---

# Current baseline

Before I27:

- production renderer forces:

```text
data-theme="dark"
```

on multiple surfaces;

- `index.html` declares:

```html
<meta name="color-scheme" content="dark" />
```

- `theme.css` defines only the Dark token set;
- the approved Dark appearance is the existing visual baseline;
- `FrontendReviewApp` intentionally uses Dark mode for design calibration;
- some production UI, especially Detailed Progress, renders simulated traffic-light controls;
- production has no `nativeTheme` integration.

I27 may change window/lifecycle structure.

Inspect before editing.

---

# 1. Follow macOS system appearance

Production DocNest must use the current macOS appearance:

```text
macOS Light
→ DocNest Light

macOS Dark
→ DocNest Dark
```

When the system appearance changes while DocNest is running:

```text
DocNest updates without restart
```

Do not add:

- Light/Dark toggle;
- theme preference;
- custom theme;
- scheduled appearance;
- project-specific theme.

System appearance is authoritative.

---

# 2. Remove production Dark-mode forcing

Audit production code for:

```text
data-theme="dark"
color-scheme: dark
hard-coded Dark-only assumptions
```

Remove Dark forcing from production surfaces.

Do not mechanically remove it from:

```text
FrontendReviewApp
Stitch/reference HTML
design calibration tools
```

Those may intentionally remain Dark for reference comparison.

Production and design-review environments are different concerns.

---

# 3. Centralize Light and Dark tokens

Keep one shared semantic token system.

Dark appearance should preserve the current approved character as closely as practical.

Define corresponding Light tokens for:

```text
window
chrome
surface
surface-hover
border
border-active

text-primary
text-secondary
text-tertiary

primary
primary-hover
primary-active

success
attention
error
```

Production components should consume semantic tokens rather than choosing separate Light/Dark colors themselves.

Do not introduce parallel component-specific theme systems.

---

# 4. Preserve semantic color meaning

Across both appearances:

```text
Primary blue
→ primary actions
→ active synchronization
→ focus/selection

Success
→ successful completed state

Attention
→ warnings
→ conflicts
→ partial success

Error
→ failures
→ destructive actions

Neutral
→ paused
→ inactive
→ not-synced states
```

Never communicate state with color alone.

Readable status text remains required.

---

# 5. Native appearance integration

Use the smallest Electron/native integration necessary to ensure application windows follow system appearance.

If I27 introduced a lifecycle/window manager, integrate appearance there rather than creating another application-global manager.

Ensure:

- BrowserWindow background matches the current appearance;
- showing/recreating the main window uses the current system appearance;
- hidden/background operation does not stop appearance tracking;
- native menus continue using native macOS appearance;
- appearance changes do not recreate the sync coordinator or application services.

Avoid visible Dark/Light flashes during window creation where practical.

---

# 6. Native window chrome

Production must not visually emulate native macOS window controls when real native controls already exist.

Audit for simulated:

```text
red / yellow / green traffic lights
fake title bars
fake system menu chrome
```

Rules:

```text
real BrowserWindow
→ use actual native window controls

ordinary renderer content
→ do not draw fake traffic lights
```

If I27 introduced a legitimate separate native utility window, use that window's native controls.

Do not create fake macOS chrome inside the renderer.

Stitch/reference HTML may retain simulated controls because it is design reference material.

---

# 7. Main-window consistency

Keep Dashboard, Project Details, and Settings visually part of one application shell.

Preserve:

```text
same toolbar grammar
same density
same spacing rhythm
same status semantics
same action hierarchy
```

Do not redesign these surfaces.

Light appearance should feel like the same DocNest product rather than a second design.

---

# 8. Dialog consistency

Audit production dialogs:

- Add Project
- Conflict Resolution
- Remove Project
- Change Storage
- Explicit Quit Confirmation
- other production contextual dialogs

Verify in both appearances:

- backdrop remains distinguishable;
- dialog boundary is visible;
- primary action remains clear;
- destructive action remains clearly separated;
- disabled controls remain readable;
- focus indicator remains visible;
- warning/error states remain understandable.

Do not redesign dialog flows.

---

# 9. Forms and native controls

Verify production:

```text
input
checkbox
radio
select
button
progress
scrollbar where applicable
```

are readable in both Light and Dark appearance.

Avoid browser-default combinations that become unreadable when `color-scheme` changes.

Keep:

- labels readable;
- validation visible;
- disabled state understandable;
- keyboard focus obvious.

---

# 10. Paths and technical display text

Continue using the approved data-font stack only where appropriate:

```text
paths
timestamps
compact metadata
approved numeric values
```

Do not convert normal interface text to monospace.

Do not add a runtime dependency on remote web fonts.

If Geist or JetBrains Mono is unavailable, existing safe local/system fallbacks must remain usable.

Do not fetch fonts from Google or another external service at runtime.

---

# 11. Accessibility polish

Verify both appearances provide:

- visible keyboard focus;
- sufficient foreground/background distinction;
- readable disabled controls;
- readable secondary text;
- text in addition to status color;
- meaningful accessible names;
- semantic buttons and inputs.

Respect:

```text
prefers-reduced-motion
```

for non-essential animation if production animations exist.

Do not remove useful state feedback merely to eliminate motion.

This is not a full WCAG certification task.

---

# 12. Window sizing and layout

Audit production layouts at realistic desktop window sizes.

Ensure:

- main toolbar does not overlap or clip;
- actions remain reachable;
- long paths truncate safely;
- dialogs fit inside the available window;
- important buttons are not pushed off-screen;
- scrollable content remains scrollable.

Do not redesign DocNest for mobile layouts.

Preserve compact macOS desktop density.

---

# 13. Review-only surfaces

Do not turn design/reference surfaces into production dependencies.

The following may remain fixed to the approved Dark calibration appearance:

```text
FrontendReviewApp
Stitch HTML references
visual calibration tools
```

Production components shared with those surfaces must still support system appearance correctly.

Do not alter approved Stitch source files merely to make production Light mode work.

---

# 14. Preserve I18–I27 behavior

I28 must not change:

- synchronization semantics;
- scheduler behavior;
- project registration;
- conflict handling;
- removal safety;
- storage migration;
- app lifecycle;
- Close vs Quit semantics;
- Menu Bar actions;
- Start at Login behavior;
- filesystem ownership;
- credentials.

If visual work reveals a functional defect, make only the smallest compatible correction with regression coverage.

If a fix requires a new product decision:

```text
NEEDS_REVIEW
```

---

# Tests

Add or strengthen focused coverage for:

## Appearance

1. production root does not force Dark mode;
2. system Light produces Light semantic tokens;
3. system Dark produces Dark semantic tokens;
4. runtime system appearance changes update the production UI;
5. no manual theme preference is introduced.

## Shared components

6. buttons remain usable in both appearances;
7. disabled controls remain distinguishable;
8. focus state remains visible;
9. status badges preserve semantic meaning;
10. callouts preserve neutral/attention/error meaning;
11. progress remains readable.

## Production surfaces

12. Dashboard renders in Light and Dark;
13. Project Details renders in Light and Dark;
14. Settings renders in Light and Dark;
15. Add Project remains readable;
16. Conflict Resolution remains readable;
17. Remove Project remains readable;
18. Change Storage remains readable;
19. UI-10 remains readable.

## Native integration

20. recreated windows use the current system appearance;
21. appearance changes do not recreate application services;
22. native menu-bar lifecycle remains functional;
23. production renderer does not simulate traffic lights where native controls are present.

## Accessibility/layout

24. status meaning is not color-only;
25. keyboard focus remains visible;
26. long paths do not break layout;
27. dialogs remain usable at supported minimum window size.

Do not add brittle pixel-perfect snapshot tests unless the repository already uses them successfully.

---

# Validation

Run focused renderer/theme tests first.

Then:

```bash
npm --prefix code/apps/desktop/renderer run test:run
npm --prefix code/apps/desktop/renderer run build
```

If Electron main-process appearance/window code changes, run the relevant lifecycle/integration tests from I27.

Then run the repository-supported backend/core regression suite required to confirm no cross-boundary regression.

Run relevant:

```text
TypeScript checks
CommonJS syntax checks
```

Fix all I28 regressions before completion.

---

# Out of scope

Do not implement:

- manual theme selection;
- additional themes;
- visual redesign;
- new navigation;
- app icon redesign;
- branding work;
- latest-run persistence;
- update checking/installation;
- signing;
- notarization;
- DMG packaging;
- Homebrew distribution;
- release automation;
- new product features.

Do not refactor unrelated modules.

---

# Completion

Recommended commit:

```text
feat(desktop): support system appearance and polish macOS UI
```

When validation passes:

```text
I28 → done
```

Push `main`.

Stop after I28.

Do not automatically start I29 unless it is separately queued and approved.
