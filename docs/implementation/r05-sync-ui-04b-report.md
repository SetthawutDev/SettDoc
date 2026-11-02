# SYNC-UI-04B — Sync Schedule Popover UI Refinement

Implemented in `/tmp/docnest-r05-integration`, branch `integration/r05-sync-ui`.

## Files changed

- `code/apps/desktop/renderer/src/components/SyncScheduleCountdown.tsx`: refined header, badge, compact read-only rows, accessible switch, concise explanations and optional Settings recovery action.
- `code/apps/desktop/renderer/src/components/sync-schedule-countdown.css`: 300px responsive translucent popover, theme-based badge colors, hairline dividers, tabular values, compact switch and focus/reduced-motion styling.
- `code/apps/desktop/renderer/src/features/dashboard/Dashboard.tsx`: wires the recovery action to the existing `openSettings` intent.
- `code/apps/desktop/renderer/src/components/SyncScheduleCountdown.test.tsx`: retains existing behavioral coverage with switch queries and checked-state assertions; adds presentation, missing-value, mixed-state and Settings recovery coverage.
- `tests/appearance/r05-sync-ui-fixture.tsx`: isolated renderer fixture now exercises all three schedule variants and the existing Settings command shape. Synthetic data remains confined to tests.
- `tests/appearance/r05-sync-ui.cjs`: appearance checks for all three states, both appearances and three viewport widths, with native Tab focus/rings, switch behavior, bounds, stacking, screenshots and reduced motion checks.
- This report.

No changes to the hook, Settings implementation, IPC/preload, shared contracts, backend, scheduler or other worktrees.

## Design comparison and states

The popover follows the supplied Stitch structure: header and one rounded status badge, three aligned rows, inset Auto-Sync control with a small status icon and switch, contextual explanation and a divided footer. It uses DocNest theme variables, subdued translucency, compact typography, tabular countdown values and restrained green/amber emphasis. Width is 300 CSS pixels, capped by available viewport width.

- **Active:** green Active badge; real countdown/Due/Queued/Syncing/blocked row values; checked switch.
- **Paused:** amber Paused badge; paused rows say On Hold; unchecked, operable switch. Active and queued work remain visible with their actual meanings.
- **Unavailable:** one neutral Unavailable badge; missing values use em dashes; disabled switch; one explanation and a functional Settings recovery action when the existing navigation callback is available.

Globally enabled scheduling with all projects individually paused keeps the switch checked while rows show On Hold. An unavailable mutation API disables the switch without falsely changing a known global enabled state.

Intentional deviations from the demo: theme colors support both light/dark appearance; unavailable uses a neutral badge because no particular failure cause is known; actual absolute countdowns replace fabricated clock times; intervals are retained as row-label title hints rather than repeated subtitles; the footer describes earliest-project eligibility and approximate evaluation cadence without inventing a next-check deadline. There are no battery/daemon claims, frozen timer promises, shortcut hints, version numbers, project counts, gradients, duplicate pause/resume buttons or extra manual sync actions. The existing navbar active-run indicator remains intact; the new control icon and badge do not continuously animate.

## Pause/resume and accessibility

One native button with `role="switch"`, stable accessible name Auto-Sync, backend-derived `aria-checked`, native disabled state, `aria-busy` and a contextual accessible description replaces the prominent action button. Enter and Space operate it. The existing synchronous duplicate-request guard and actionable error feedback remain in use. The command remains `settings.perform({ type: "setGlobalPause", paused })`, routed through existing validation to `setGlobalAutomaticPaused`.

The existing backend confirmation and awaited schedule refresh remain unchanged. There is no optimistic checked-state mutation or countdown reset. Project pauses, active work, manual sync, retries and Settings cache invalidation remain unchanged. Existing five-second polling/focus/visibility refresh and navigation remount behavior continue observing external Settings changes.

Keyboard tests cover Tab, ArrowDown, Enter, Space, Escape, focus restoration, outside-click and tab dismissal. The Electron checks verify actual keyboard focus and visible focus rings on the switch and recovery action. Focus emulation is enabled after loading the isolated hidden renderer so native focus styling can be checked. Reduced-motion settings disable switch transitions and existing navbar animation.

## Validation

- Focused renderer suites: **45 passed** (countdown, UI integration, Settings live service).
- Full renderer suite: **386 passed across 36 files**.
- Relevant backend suites: **118 passed** (scheduler, coordinator, shutdown, schedule projection/IPC and R05 integration).
- TypeScript: `npm run typecheck --prefix code/apps/desktop/renderer` passed.
- Production build: `npm run build --prefix code/apps/desktop/renderer` passed.
- Electron appearance: **18 state/theme/width combinations passed**, plus reduced motion and no renderer errors. Widths: 1200, 760 and 390 CSS pixels; appearances: light and dark; states: running, paused and unavailable. Checks include viewport bounds, stacking above Dashboard content, switch state/action, focus rings, Escape restoration and existing manual-mode menu regression.
- Rendered screenshots inspected for dark Active, dark Paused, narrow dark Unavailable and light Active. Final screenshots are in `/var/folders/wz/1v8sbp7n3nd1lj453w0rmsk40000gn/T/docnest-r05-ui-XGBeXi`.
- Diff/whitespace integrity passed for tracked and affected untracked files. A pre-edit SHA-256 inventory confirms only the six intended existing files changed; no prior files were removed or unrelated integration changes modified.

## Remaining manual QA and safety

VoiceOver announcements, increased system text size and live-app appearance switching remain manual QA items. Electron visual validation uses an isolated synthetic renderer; the existing QA app and production data were left untouched. No live Notion synchronization was needed.

No commit, push, merge, rebase, branch switch or discarded changes. No changes to `/tmp/docnest-r05` or `/tmp/docnest-r05-sync03`.
