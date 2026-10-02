# I25 — Frontend UX and NFR Hardening

## Preflight

Before editing:

```bash
git status
git branch --show-current
git pull --ff-only origin main
```

Confirm:

- `I24` is complete.
- branch is `main`.
- working tree is clean.

Read:

```text
AGENTS.md
agents/integration/AGENTS.md
```

Inspect all production frontend surfaces and live services.

If a visible control requires undefined product behavior or a new backend decision, stop with:

```text
NEEDS_REVIEW
```

Do not invent product behavior.

---

# Goal

Harden the production UI so every interaction is:

```text
functional
clear
safe
consistent
accessible
```

Core rule:

```text
Every visible control must either:

1. perform a supported action;
2. clearly explain why it is unavailable; or
3. not appear in the production UI.
```

I25 is interaction and NFR hardening.

Do not redesign the application.

---

# Scope

Audit production versions of:

- Dashboard
- Project Details
- Add Project
- Detailed Progress
- Conflict Resolution
- Remove Project
- Settings
- Change Storage

Ignore mock/review-only surfaces unless they share components with production.

---

# 1. Interaction audit

For every production:

```text
button
form
checkbox
radio
dialog action
close/dismiss action
navigation action
```

verify:

1. activation performs the intended action;
2. immediate feedback is visible;
3. duplicate activation is prevented;
4. pending state is clear;
5. success is understandable;
6. failure is understandable;
7. recovery is possible;
8. keyboard behavior is correct.

Fix gaps found during this audit.

---

# 2. Pending states

Noticeable asynchronous actions must show pending state.

Examples:

```text
validation
settings changes
sync commands
conflict decisions
project removal
storage migration
```

While pending:

- prevent duplicate submissions;
- disable only incompatible controls;
- keep unrelated safe actions usable;
- use existing loading/progress patterns;
- do not invent percentages or ETA.

Prefer clear action labels such as:

```text
Validate → Validating…
Save → Saving…
Delete Local Files → Deleting…
```

---

# 3. Success feedback

Do not add feedback when success is already obvious through navigation or state change.

Examples that generally need no extra toast:

```text
Add Project → Dashboard
Remove Project → Dashboard
Change Storage → Settings
```

Use lightweight success feedback only when the result would otherwise be unclear.

Examples:

```text
path copied
pause/resume completed
small settings mutation completed
```

Prefer one reusable accessible toast/status primitive.

Do not create a notification system.

---

# 4. Error feedback

Errors must tell the user:

```text
what happened
what they can do next
```

Include a reason only when safely known.

Never expose:

- raw exceptions
- stack traces
- IPC/preload terminology
- manifests
- hashes
- internal IDs
- credentials
- native helper/debug details

Use concise product-level language.

---

# 5. Disabled controls

Do not leave unexplained disabled actions.

If the reason is not obvious, provide nearby helper text or an accessible description.

Examples:

```text
Sync unavailable because storage is unavailable.
Move Existing Mirrors unavailable because the original location is unavailable.
```

Do not rely on color alone.

---

# 6. Forms

Production forms must:

- preserve input after recoverable failure;
- show validation near the relevant field;
- prevent duplicate submission;
- support Enter for the intended primary action;
- avoid silent failure;
- preserve reasonable focus after validation errors.

Do not introduce a new form framework.

---

# 7. Dialog behavior

For every production dialog:

- Escape dismisses only when safe;
- active destructive work cannot be dismissed ambiguously;
- close must not imply cancellation when cancellation is unsupported;
- destructive actions remain explicit;
- safe defaults remain unchanged.

Important distinctions:

```text
Close Detailed Progress
≠
Cancel Sync
```

```text
Later
≠
Resolve Conflict
```

---

# 8. Navigation

Verify these flows:

```text
Dashboard
→ Project Details
→ Dashboard
```

```text
Dashboard
→ Add Project
→ Dashboard
```

```text
Dashboard / Project Details
→ Detailed Progress
→ original surface
```

```text
Dashboard / Project Details
→ Conflict Resolution
→ original surface
```

```text
Project Details
→ Remove Project
→ Dashboard
```

```text
Settings
→ Change Storage
→ Settings
```

Requirements:

- closing Detailed Progress does not cancel sync;
- `Later` preserves unresolved conflict state;
- failures remain on a useful recovery surface.

---

# 9. Empty states

Provide clear production empty states for:

- zero projects;
- no previous sync result;
- empty project tree when valid.

Where useful, state the next available action.

Do not add marketing content.

---

# 10. Accessibility baseline

Ensure major production controls have:

- semantic elements;
- associated labels;
- accessible names;
- visible keyboard focus;
- keyboard activation;
- text status in addition to color;
- correct disabled semantics;
- safe Escape behavior.

Use existing design tokens.

Do not attempt full WCAG certification.

---

# 11. Shared components

Prefer improving existing components.

Create a shared primitive only when multiple production surfaces need it.

Allowed examples:

```text
Toast / status feedback
pending Button behavior
FormField / ErrorMessage
accessible helper text
```

Do not introduce:

- global state framework
- routing framework
- notification framework
- new design system

---

# 12. Preserve product behavior

Do not change the functional semantics completed in I18–I24.

Preserve:

- sync behavior;
- conflict behavior;
- project removal safety;
- Add Project rules;
- storage migration rules;
- filesystem ownership rules;
- scheduler behavior.

If UX work reveals a real implementation defect, make the smallest compatible fix and add regression coverage.

If fixing it requires a new product decision:

```text
NEEDS_REVIEW
```

---

# Tests

Add or strengthen production renderer coverage for:

## Controls

1. production actions have real handlers;
2. unavailable actions have clear context;
3. duplicate submissions are blocked.

## Pending / feedback

4. async actions expose pending state;
5. invisible successful actions expose feedback;
6. failures provide recovery guidance.

## Forms

7. recoverable failures preserve input;
8. Enter submits valid forms;
9. invalid input does not silently submit.

## Dialogs

10. safe dialogs support Escape;
11. active protected operations cannot be dismissed incorrectly;
12. destructive defaults remain safe.

## Navigation

13. Add Project returns to Dashboard.
14. Detailed Progress returns to its origin.
15. Conflict Resolution returns to its origin.
16. Remove Project returns to Dashboard.
17. Change Storage returns to Settings.

## Empty / accessibility

18. zero-project state is clear.
19. no-sync-history state is clear.
20. empty project-tree state is clear.
21. major controls have accessible names and labels.
22. status is not communicated by color alone.

---

# Validation

Run:

```bash
npm --prefix code/apps/desktop/renderer run test:run
npm --prefix code/apps/desktop/renderer run build
```

Run relevant TypeScript/static checks.

If backend contracts or behavior are touched, also run the affected backend/integration tests.

Fix all I25 regressions before committing.

---

# Out of scope

Do not implement:

- system Light/Dark mode
- Menu Bar
- background/quit lifecycle
- new Start-at-Login architecture
- latest-run persistence
- update installation
- release packaging
- run-history browser
- analytics/log viewer
- new sync features
- new product workflows
- visual redesign

Do not refactor unrelated code.

---

# Git workflow

After validation:

```bash
git status
git diff --stat
```

Stage only relevant changes.

Recommended commit:

```bash
git commit -m "feat(desktop): harden frontend interaction feedback"
```

Push:

```bash
git push
```

Do not force-push, rebase shared history, or merge unrelated branches.

Update:

```text
queue.yaml
I25 → done
```

Then continue according to the implementation queue rules.
