# DocNest 1.0.1: in-app update checking

Implemented in the existing Settings Updates group. This is source work for the
next version; no V1.0.0 artifacts are rebuilt or published by this task.

## Behavior

- Main reads the installed version from Electron `app.getVersion()`.
- After service initialization, a timer checks after 15 seconds, then every six
  hours while the application runs, including when its window is hidden.
- Manual checks use the same checker. Concurrent requests are shared and checks
  are limited to one per minute per running process. Settings snapshot reads do
  not make HTTP requests. Rate-limit responses back off for at least six hours
  and honor a later GitHub Retry-After/reset time.
- A public, unauthenticated GET to
  `https://api.github.com/repos/SetthawutDev/DocNest-Releases/releases/latest`
  retrieves GitHub's designated latest stable release, following the
  [official Releases API](https://docs.github.com/en/rest/releases/releases#get-the-latest-release). Drafts, prereleases,
  unpublished/malformed releases, invalid semantic versions, and unexpected
  release URLs are rejected. Equal or older published versions never offer an
  update. SemVer numeric and prerelease ordering are supported; build metadata
  does not change precedence. No runtime dependency was added because packaged
  runtime modules are staged as a closed set without node_modules.
- The entire request, including JSON body retrieval, has a ten-second timeout.
  Offline, timeout, API, malformed-data, and rate-limit failures resolve to
  Unable to check. They do not throw into sync or change project storage.
- The preload forwards update snapshots without Electron events. Settings
  subscribes while mounted, unsubscribes on departure, and refreshes on return.
  Other Settings groups continue using their existing behavior.

## Settings and downloads

Settings shows the installed version and Not checked, Checking, Up to date,
Update available, or Unable to check. It shows the latest known published
version and Release Notes after a valid response. If a later check fails, known
version/notes remain visible, the status becomes Unable to check, and Download
Update is disabled by omission. Check for Updates is disabled during a request.
Checks during cooldown return the existing result without another request.

Download Update appears only for a newer release on a Darwin ARM64 process with
an uploaded, nonempty `DocNest-<version>-arm64[-local].dmg` asset whose download
URL belongs to the matching release in the approved repository. Intel assets
are never selected. A release with no compatible asset shows an explanation and
still permits reading its notes.

Download Update and Release Notes open the same official GitHub release tag page
in the default browser following an explicit click. Main validates the exact
HTTPS repository/tag destination, rechecks eligibility for downloads, authorizes
the calling window's main frame, and accepts no renderer-supplied URL. The user
chooses the ARM64 DMG and installs it manually. Nothing downloads, executes, or
replaces an application automatically.

## Changed files for this task

Production sources (relative to repository root):

- `code/apps/desktop/main/src/update-checker.cjs` (new checker)
- `code/apps/desktop/main/src/main.cjs` (startup and quit timer wiring)
- `code/apps/desktop/main/src/settings-ipc.cjs` (snapshot, commands, events)
- `code/apps/desktop/preload/src/preload.cjs` (update subscription)
- `code/packages/shared-contracts/src/desktop-settings.cjs` (exact commands/event)
- `code/apps/desktop/renderer/src/desktop.d.ts` (typed IPC boundary)
- `code/apps/desktop/renderer/src/features/settings/Settings.tsx`
- `code/apps/desktop/renderer/src/features/settings/settings.types.ts`
- `code/apps/desktop/renderer/src/features/settings/settings.live.ts`
- `code/apps/desktop/renderer/src/features/settings/settings.mock.ts`
- `code/apps/desktop/renderer/src/services/useInteraction.ts` (quiet pending
  feedback and useful action names)
- `code/apps/desktop/package.json` and `package-lock.json`
- `code/apps/desktop/renderer/package.json` and `package-lock.json`
  (next source version 1.0.1)

Tests:

- `tests/integration/desktop-update-checker.test.cjs` (new)
- `tests/integration/desktop-update-startup.test.cjs` (new startup wiring test)
- `tests/integration/desktop-qa-launch.test.cjs` (mock the newly wired checker and installed version)
- `tests/integration/desktop-shared-sync-queue.test.cjs` (one appended isolation test)
- `code/apps/desktop/renderer/src/features/settings/settings-updates.test.tsx` (new)
- `code/apps/desktop/renderer/src/features/settings/settings.test.tsx`
- `code/apps/desktop/renderer/src/features/settings/settings.live.test.ts`

This document records implementation and verification. Existing uncommitted
changes in overlapping files were retained. Incremental Sync, bundle identity,
filesystem helper, read-only CLI, credentials, and published artifacts were not
modified by this implementation.

## Manual verification

1. From `code/apps/desktop`, run `npm run build`, then `npm run start:qa` to use
   the existing isolated QA profile. Do not enable Start at Login in QA mode.
   For packaged verification, build a separate 1.0.1 ARM64 local package using
   the established packaging instructions; keep V1.0.0 artifacts intact.
2. Open Settings. Verify version 1.0.1, initially Not checked; after about 15
   seconds it should reach Up to date against published V1.0.0. The latest known
   version can be lower than the installed version without offering a download.
3. After at least one minute, disconnect networking and click Check for Updates.
   Expect Checking then Unable to check within ten seconds. Other Settings and
   normal application use should remain available. Restore networking, wait one
   minute, and check again to recover.
4. Close/reopen Settings and click Check repeatedly. Confirm the same result is
   retained during cooldown. Leave the app in the background to verify the
   six-hour check if desired; deterministic tests cover the timer behavior.
5. Click Release Notes after a successful check. Confirm the default browser
   opens `https://github.com/SetthawutDev/DocNest-Releases/releases/tag/v1.0.0`.
6. The available-update/download path is covered by mocked 1.0.2 responses in
   automated tests. Live end-to-end download verification requires a future
   higher stable release with a matching ARM64 DMG; do not alter public releases
   or installed version metadata just to force this path.

## Remaining limitations

The final V1.0.1 application is ad-hoc signed and not Apple notarized;
installation is manual. See the [signature correction](../release/1.0.1-signature-investigation.md).
V1.0.0
installations contain no checker and must manually install V1.0.1 first. Check
history/cooldown is held in memory and resets on application restart. No GitHub
token is used, so public API limits still apply. Compatibility relies on the
published ARM64 asset naming convention and trusted release metadata; the
checker does not inspect installer contents or enforce future releases' macOS
minimum-version requirements. No live future-release download or GUI acceptance
is claimed by automated tests.

## Automated verification results

- `node --test tests/integration/desktop-update-checker.test.cjs tests/integration/desktop-update-startup.test.cjs`:
  33 passed, including mocked releases, malformed versions/data, offline/API/
  timeout/rate-limit outcomes, timer scheduling, cooldown/deduplication,
  ARM64 compatibility, IPC/preload security and installed-version startup wiring.
- `tests/integration/desktop-shared-sync-queue.test.cjs`: all 4 tests passed in
  both the focused run and the full backend run, including the new active-sync
  isolation test. Real coordinator/storage behavior uses synthetic fixtures.
- `node --test tests/engine/*.test.cjs tests/integration/*.test.cjs`: 1,540 tests,
  1,529 passed, 10 intentionally skipped, one QA-launch mock failure. The existing
  mock did not provide Electron's `app.getVersion()`/quit hook or isolate the new
  checker. It was updated; `node --test tests/integration/desktop-qa-launch.test.cjs`
  then passed all 8 tests. There are no remaining known failures. The entire
  backend suite was not repeated after this test-only harness correction; the
  33 update/startup tests were also rerun after tightening asset-size validation.
- `npm run test:run` in `code/apps/desktop/renderer`: 53 files, 583 tests passed,
  including all five displayed update states and the manual/live action flow.
- `npm run build` in `code/apps/desktop`: TypeScript (`tsc --noEmit`) and Vite
  production build passed. The full backend run also verified production staging,
  packaging configuration, native helpers, lifecycle and read-only CLI fixtures.
- `git diff --check`: passed.

These automated tests do not depend on live GitHub responses or real Notion data.
Ten environment-dependent tests in the existing backend suite were skipped;
no packaged GUI or live future-release download acceptance is claimed.
