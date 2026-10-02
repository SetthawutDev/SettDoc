# I28 validation — DONE

Final review resolution: 2026-10-03. Reviewed the existing final I28 working tree
on `main`. All required deterministic gates passed. No actual implementation
failure or unresolved product decision was found. I28 is done under the owner's
instruction that successful native Electron launch from this execution environment
is not a completion requirement.

## Final automated results

| Validation | Result |
| --- | --- |
| Focused I28 source/theme contract checks | PASS — 9 tests |
| Focused renderer appearance-related components and production surfaces | PASS — 66 tests across 10 files |
| Applicable I27 lifecycle, Start at Login and coordinator-shutdown regressions | PASS — 35 tests |
| Full renderer suite | PASS — 235 tests across 29 files |
| Renderer build and TypeScript check | PASS — `tsc --noEmit` and Vite production build |
| Backend/core and desktop integration regression suite | PASS — 582 tests; zero failures/skips |
| CommonJS syntax | PASS — 87 repository files under `code`, `tests` and `scripts`, including the appearance harness |
| `git diff --check` | PASS |

Commands executed:

```bash
node --test /tmp/docnest-i28-theme-contract.test.cjs
npm --prefix code/apps/desktop/renderer run test:run -- src/test/components.test.tsx src/features/detailed-progress/detailed-progress.test.tsx src/features/quit-confirmation/quit-confirmation.test.tsx src/features/dashboard/dashboard.test.tsx src/features/project-details/project-details.test.tsx src/features/settings/settings.test.tsx src/features/add-project/add-project.test.tsx src/features/conflict-resolution/conflict-resolution.test.tsx src/features/remove-project/remove-project.test.tsx src/features/change-storage/change-storage.test.tsx
node --test tests/integration/desktop-app-lifecycle.test.cjs tests/integration/desktop-start-at-login.test.cjs tests/integration/desktop-coordinator-shutdown.test.cjs
npm --prefix code/apps/desktop/renderer run test:run
npm --prefix code/apps/desktop/renderer run build
node --test tests/engine/*.test.cjs tests/integration/*.test.cjs
# Enumerated CommonJS files with rg --files, then ran node --check on each.
git diff --check
```

The temporary source/theme test script parses the current shared CSS with PostCSS
and checks both semantic color sets, native background agreement, the exact
foundation fixture's foreground/background contrast pairs, production scheme
inheritance, native update callback scope, chrome removal, local font fallbacks,
focus/disabled styles, reduced motion, and dialog/path layout safeguards. These
are deterministic source checks; they do not claim browser-computed rendering or
native GUI validation. Existing renderer tests verify component semantics and
interaction behavior. The temporary script introduces no repository source change.

## Static requirement verification

- Production no longer forces Dark appearance: `index.html` advertises `light dark`;
  MainWindowShell, LoadFeedback and Detailed Progress inherit the shared scheme.
  Remaining Dark overrides belong to design review, MenuBarPreview or test helpers.
  The review entry point is gated by `import.meta.env.DEV`; production uses DocNestApp.
- System appearance is authoritative: the existing main-window owner sets
  `nativeTheme.themeSource = "system"`; no manual theme preference or control was
  introduced. Shared `light-dark()` tokens respond through Chromium's system scheme
  without a renderer remount or a new appearance manager.
- Both Light and Dark values exist for all required window/chrome/surface, border,
  text, primary, success, attention and error tokens. Components retain shared
  semantic mappings and readable status labels; status meaning is not color-only.
- Native appearance changes only update BrowserWindow background color. Creation
  and recreation read the current native appearance. Hidden/background operation
  retains the listener; shutdown removes it. Lifecycle tests confirm initial
  Light/Dark backgrounds, hidden updates, recreated windows, login launch without
  a window, unchanged service/coordinator/menu initialization, and listener cleanup.
- BrowserWindow retains real native chrome. Simulated traffic lights were removed
  from Detailed Progress and the Conflict Resolution, Explicit Quit Confirmation
  and Update Approval production dialogs.
- No remote runtime font dependency was introduced. Interface and data stacks
  retain local/system fallbacks; no remote font import or download is present.
- Accessibility safeguards are present: visible keyboard focus, semantic buttons
  and inputs, meaningful accessible names, textual status/progress feedback,
  distinct disabled states, modal focus containment/Escape dismissal, and a
  `prefers-reduced-motion: reduce` rule disabling nonessential animation/transitions.
- Layout safeguards include a 760×600 native minimum, truncating paths with full
  title text, wrapping actions, viewport-limited dialogs and scrolling content.
  Actual native minimum-size rendering remains subject to the limitation below.

## Native Electron validation

**VALIDATION_ENVIRONMENT_UNAVAILABLE**

The established execution-environment limitation is retained as evidence, not an
implementation failure: I27's automated Electron smoke aborted with SIGABRT;
I28's appearance validation also aborted with SIGABRT; and the Electron executable
aborts even for `--version`, before DocNest startup or I28 appearance code can run.
The owner subsequently launched and manually validated the real Electron app
successfully from normal macOS Terminal after I27.

No new Electron launch was required or attempted during this review resolution.
The existing Chromium appearance harness (`tests/appearance/verify.cjs` and
`fixtures.tsx`) remains unavailable here. Native/computed Light/Dark rendering,
live system appearance transitions and GUI minimum-size layout are not claimed
as automated passes. The owner's I27 manual validation is context, not an I28
visual validation claim. This limitation does not block I28 completion under the
explicit review-resolution instruction.

Only this report and I28's queue status were edited during this resolution.
No production, contract or test source changes were made. No commit, push, pull,
merge, rebase or branch switch was performed. No subsequent task was started.
