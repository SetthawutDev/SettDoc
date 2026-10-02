# I25 — Frontend UX and NFR Hardening

## Preflight

- Confirm I24 is `done`.
- Inspect every production surface and live service after I18–I24.
- Do not redesign product flows or introduce new core features.
- If a visible control depends on an undefined backend/product behavior, stop with `NEEDS_REVIEW` rather than inventing it.

## Goal

Harden the production UI so every visible control has clear, safe, accessible interaction behavior.

Core rule:

```text
Every visible control must:
1. perform a real action, or
2. clearly communicate why it is unavailable, or
3. be removed from the production surface.
```

This iteration is interaction/NFR hardening, not a visual redesign.

## Required audit

Audit production versions of at least:

- Dashboard;
- Project Details;
- Add Project;
- Detailed Progress;
- Conflict Resolution;
- Remove Project;
- Settings;
- Change Storage.

For every button, menu/action, radio, checkbox, form submission, dialog close/dismiss, and navigation control, verify:

1. what happens immediately after activation;
2. duplicate-click protection;
3. state while work is pending;
4. success feedback;
5. failure feedback;
6. recovery path;
7. keyboard/focus behavior;
8. whether the user can tell what happened.

Fix gaps found by this audit.

## Interaction requirements

### Loading/pending

Noticeable asynchronous operations must expose a pending state.

While pending:
- disable duplicate destructive/submission actions;
- do not disable unrelated safe navigation unless required;
- use existing button/progress patterns;
- avoid fabricated percentages.

### Success feedback

Add a small reusable success-feedback mechanism where an operation succeeds without an obvious navigation/state change.

Prefer a lightweight accessible toast/status treatment.

Do not add a complex notification center.

Avoid redundant success toasts when the resulting screen/state already makes success unmistakable.

### Errors

Replace generic/no-op failures with concise user-facing guidance:

```text
what happened
why, when safely knowable
what the user can do next
```

Never expose:
- raw exception text;
- IPC/preload terminology;
- manifests/hashes/internal IDs;
- credentials;
- worker/daemon/debug details.

### Disabled controls

A disabled action whose reason is not obvious must have nearby helper text, accessible description, or equivalent explanation.

Do not rely on color alone.

### Forms

- preserve entered values on recoverable validation failure;
- show validation near the relevant field;
- Enter triggers the safe intended primary action;
- pending submission prevents duplicates;
- invalid submission does not silently do nothing.

### Dialogs/destructive actions

- Escape dismisses only when dismissal is safe;
- destructive actions remain explicitly labeled;
- pending destructive operations cannot be dismissed in a way that implies cancellation when cancellation is unsupported;
- defaults remain the safe choice.

### Navigation consistency

Verify:
- Back returns to the expected parent;
- modal/surface completion returns to the documented origin;
- closing Detailed Progress does not cancel sync;
- Later in Conflict Resolution preserves unresolved state;
- Remove Project completion returns to Dashboard;
- Change Storage success returns to refreshed Settings;
- Add Project success returns to Dashboard.

### Empty states

Provide clear production empty states for:
- zero projects;
- no sync history where applicable;
- empty mirror tree where legitimate.

Do not add marketing content.

### Accessibility baseline

Ensure production controls provide:
- semantic buttons/inputs;
- visible keyboard focus;
- accessible names;
- labels associated with inputs;
- readable status text in addition to color;
- safe Escape behavior;
- keyboard activation;
- reasonable contrast using existing design tokens.

Do not attempt a full WCAG certification in this task.

## Shared components

Prefer fixing/reusing existing shared components rather than one-off behavior.

Create small shared primitives only when multiple surfaces genuinely need them, such as:
- Toast/status feedback;
- consistent pending Button treatment;
- FormField/ErrorMessage;
- accessible helper text.

Do not create a new global state framework.

## Testing

Add/strengthen renderer tests so production live flows cover:

1. all production-visible buttons have real handlers or intentional disabled explanations;
2. duplicate submissions are guarded;
3. pending states appear for async operations;
4. success feedback appears where state/navigation does not already communicate success;
5. failures provide actionable safe feedback;
6. recoverable forms preserve input;
7. Enter submits valid forms;
8. Escape dismisses safe dialogs and cannot dismiss protected pending operations;
9. navigation returns to correct origins;
10. empty states render correctly;
11. keyboard focus remains visible/usable for major flows;
12. no user-facing internal/debug terminology is introduced.

Run:

```bash
npm --prefix code/apps/desktop/renderer run test:run
npm --prefix code/apps/desktop/renderer run build
```

Also run relevant backend/integration tests for any contract behavior touched by UX fixes.

## Out of scope

Do not implement:
- system Light/Dark mode;
- Menu Bar;
- background quit lifecycle;
- Start-at-Login architecture changes beyond fixing an already-wired control;
- update installation/release engineering;
- run-history browser;
- logs/analytics;
- new synchronization features;
- new product workflows.

## Completion

Recommended commit:

```text
feat(desktop): harden frontend interaction feedback
```

Update `queue.yaml`: I25 → `done`.

Push `main`, then continue according to the queue runner.
