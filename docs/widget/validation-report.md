# Small Widget implementation and validation

Final integration status: **NEEDS_REVIEW** for approved identities, entitlements,
signed App Group access, host packaging integration and actual WidgetKit operation.
The source implementation and available isolated tests are complete. This is not
a claim that an installed widget is registered or operational.

Worktree: `/tmp/DocNest-Small-Widget` (temporary).
Branch: `feat/macos-small-widget`.
Committed baseline: `c3b06405605fc37046412ed8e6f1f00f6ef28c4c`.
Validation date: October 25, 2026, Asia/Bangkok.

## Isolation and review

- The owner authorized this temporary fourth worktree under integration instructions.
- The branch was created directly from the committed baseline. No unfinished main
  fixes were copied or committed. No source edits were made in any of the three
  existing worktrees. The final main-worktree status still shows the original
  packaging, rate-limit and validation-progress changes; no widget files were
  added there.
- PR #1 was inspected read-only, including its file patches, architecture and
  staging/signing assumptions. Its open draft remains unmodified and unmerged.
- The current uncommitted main packaging implementation was also reviewed, but is
  not part of this worktree. Integration must wait for those fixes to be committed
  and validated. See [integration instructions](integration.md).
- Renderer dependencies were copied as installed, ignored test dependencies into
  the temporary worktree without modifying the source dependency directory.
- No commits, merges, pushes, installations, releases, notarization, signing,
  extension registration, DocNest host packaging or DMG construction occurred.
- No Notion mutation/request, production credential access or private document
  content was used. All executed widget tests use synthetic data and temporary
  files. Generated executables, captures and compiler caches remain outside Git.

## Completed checks

Environment: macOS arm64, Swift 6.1, macOS SDK 15.4, Command Line Tools selected at
`/Library/Developer/CommandLineTools`, Node 20.17.0.

| Check | Actual result |
| --- | --- |
| Final `node --test tests/engine/*.test.cjs tests/integration/*.test.cjs` | **659 passed**, 0 failures/skips/cancellations; includes real existing SafeFilesystem tests |
| Existing renderer `npm --prefix code/apps/desktop/renderer run test:run` | **236 passed** across 29 files |
| Renderer production build and TypeScript | **PASS** |
| CommonJS syntax checks over relevant main/native build/shared/storage/integration sources | **55 passed** |
| `git diff --check` | **PASS** |
| Widget executable compiled/linked with `-application-extension`, macOS 14 target, arm64, SDK 15.4 | **PASS** |
| Bridge helper compiled/linked with warnings as errors, arm64, correct embedded Info.plist | **PASS** |
| `lipo -verify_arch arm64` for both native executables | **PASS** |
| Swift/JavaScript schema compatibility | **24 fixtures passed**, including all eight states, historical closed state, absent nullable keys, invalid versions/counts/timestamps and forbidden data |
| Swift freshness/model tests | **PASS**: current state, historical labeling, 24-hour expiry, future snapshot rejection and five-minute Syncing expiry |
| SF Symbol availability | **PASS** for all eight states |
| Native snapshot I/O | **PASS**: missing fallback, round trip, exclusive/private staging, atomic replacement, fsync path, no staging debris, invalid publication preserves old file, symlink and hardlink rejection |
| Configured but unsigned App Group access | **PASS (denied safely)**: embedded test configuration was confirmed present; missing real entitlement prevents container access |
| Native helper given a valid snapshot without signing entitlement | **PASS (exit 1)**, generic error only; no fake App Group directory created |
| Offscreen SwiftUI rendering | **16 views rendered**: all eight states, Light and Dark, 170 pt square at 2x; representative Synced, Unavailable and Not Configured captures inspected |
| Small/static/read-only source checks | **PASS**: only systemSmall, StaticConfiguration, native background and widgetURL; no AppIntent, extra family, button or networking |
| Cold/warm widget-open URL handling | **PASS in Electron lifecycle mocks**: exact open route shows app, unrelated route does not trigger sync |
| Optional bridge lifecycle | **PASS**: widget startup cannot delay UI; closed publication follows coordinator drain |

The regression count is based on this committed baseline: 622 existing tests plus
35 widget tests and two new lifecycle tests. It intentionally does not include
the unfinished rate-limit/validation-progress/packaging tests on main.

Status tests cover no projects, one/multiple successes, syncing/canceling,
failure, partial success, unresolved conflict, global/individual pause, never
synced, hierarchy-only success, missing/invalid/future timestamps, restart,
project removal and mixed-condition precedence. Failed/canceled/partial results
do not advance the successful timestamp. Metadata tests verify retained completed
transaction history is accepted, incomplete history is refused, quarantine bytes
are not exported, and missing mirrors are not created by observation.

## Native validation commands and artifacts

`node tests/widget/validate-native.cjs` compiles and executes the native model and
file tests and compiles the actual widget/helper. A repeat may pass an existing
temporary output directory as the second argument to reuse the compiler cache.
Only fixture identifiers under `invalid.fixture.*` / `TESTTEAM01.fixture-only`
are embedded by this test; none are registered or production defaults.

The offscreen render test was compiled using:

```sh
xcrun swiftc -D WIDGET_VIEW_TESTS -parse-as-library -warnings-as-errors \
  -module-cache-path /tmp/docnest-widget-native-build/module-cache \
  code/apps/macos-widget/Sources/WidgetSnapshot.swift \
  code/apps/macos-widget/Sources/SharedContainer.swift \
  code/apps/macos-widget/Sources/DocNestWidget.swift \
  tests/widget/WidgetViewRenderTests.swift \
  -o /tmp/docnest-widget-view-tests
/tmp/docnest-widget-view-tests /tmp/docnest-widget-view-captures
```

These are offscreen native SwiftUI view captures, **not** screenshots from an
installed WidgetKit gallery entry. The test-only 170 pt frame/background does not
replace the production widget's system container background or margins.

Temporary evidence:

- `/tmp/docnest-widget-final-regression.tap`
- `/tmp/docnest-widget-native-build/` (compile-only native output)
- `/tmp/docnest-widget-view-captures/` (16 synthetic PNGs)
- Native schema/I/O validation output: printed by `validate-native.cjs` in the
  current system temporary directory; no generated files belong in commits.

## Unverified and blocked — NEEDS_REVIEW

1. No owner-approved production bundle IDs, App Group, Team ID, URL scheme or
   signing identity exists. Configuration remains null/NEEDS_REVIEW. Entitlement
   templates are proposals for review, not activated production entitlements.
2. Valid signed shared-container access, provisioning and same-team nested signing
   were not tested. Unsigned denial proves a safe failure path only.
3. Actual WidgetKit registration/discovery, timeline delivery/reload attribution
   from the embedded helper, installation/Gatekeeper behavior and OS click-to-open
   were not tested. Lifecycle mocks and direct SwiftUI rendering do not establish
   those results.
4. Full Xcode/WidgetKit preview or host-extension validation cannot run here:
   `xcodebuild -version` reports that the selected developer directory is Command
   Line Tools. This did **not** prevent native source compilation and linking.
5. Non-full-color WidgetKit rendering, accessibility in the actual system host,
   physical desktop Small dimensions across supported macOS versions, login/crash
   delivery in WidgetKit, and Intel runtime behavior remain unverified.
6. Future packaging must integrate only after the current bug fixes are committed
   and validated. The additive packaging plan is prepared, but no host .app/.dmg
   was built or modified. Preserve the SafeFilesystem helper/security boundaries.

WidgetKit may apply requested entries or reloads late. Historical stable statuses
carry an As of label; expired Syncing becomes Unavailable at its requested expiry
entry. A long job without another app-state event can conservatively lose its live
claim. No polling/monitoring service or security bypass was added to avoid this.

## Changed files

Existing files modified (widget hooks only):

- `code/apps/desktop/main/src/app-lifecycle.cjs`
- `code/apps/desktop/main/src/main.cjs`
- `code/apps/desktop/main/src/sync-coordinator.cjs`
- `code/apps/desktop/main/src/sync-runtime.cjs`
- `code/packages/storage/src/settings-repository.cjs`
- `tests/integration/desktop-app-lifecycle.test.cjs`

New files:

- `code/apps/desktop/main/src/widget-status.cjs`
- `code/apps/desktop/main/src/widget-project-reader.cjs`
- `code/apps/desktop/main/src/widget-controller.cjs`
- `code/apps/desktop/main/src/widget-publisher.cjs`
- `code/apps/desktop/main/src/widget-integration.cjs`
- `code/packages/shared-contracts/src/widget-status.cjs`
- `code/packages/storage/src/state-observer.cjs`
- `code/apps/macos-widget/Sources/DocNestWidget.swift`
- `code/apps/macos-widget/Sources/WidgetSnapshot.swift`
- `code/apps/macos-widget/Sources/SharedContainer.swift`
- `code/apps/macos-widget/Sources/WidgetBridge.swift`
- `code/apps/macos-widget/Sources/AtomicSnapshotWriter.swift`
- `code/apps/macos-widget/build.cjs`
- `code/apps/macos-widget/packaging-integration.cjs`
- `code/apps/macos-widget/configuration.example.json`
- `tests/integration/desktop-widget.test.cjs`
- `tests/widget/NativeSnapshotTests.swift`
- `tests/widget/WidgetViewRenderTests.swift`
- `tests/widget/validate-native.cjs`
- `docs/widget/architecture.md`
- `docs/widget/integration.md`
- `docs/widget/validation-report.md`

Changes remain uncommitted in the isolated feature worktree. Keep that worktree
until successful owner-controlled integration, then remove the temporary worktree.
