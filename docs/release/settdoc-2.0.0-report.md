# SettDoc v2.0.0 release report

Prepared on 2026-11-05 from v1.0.3 source commit
`814fc37aa244280588d1d82a3abe281aca30663e` on `stabilization/docnest-v2`.

## Scope

Official major rebranding milestone; version-only update to desktop/renderer
package metadata and root lockfile versions. Dependencies, production source,
tests, bundle identifier (`io.github.setthawutdev.docnest`), DocNest profile
and session paths, Keychain identity, settings and storage formats are unchanged.
No features, refactoring or migration. Unrelated pre-existing local changes
are excluded from the release commit. The source repository main remains at
`c3b06405605fc37046412ed8e6f1f00f6ef28c4c`.

Both macOS architectures were rebuilt with the existing pipeline, Node 22.14.0,
Electron 39.8.10, macOS 15 minimum and ad hoc signing. Developer ID signing and
Apple notarization remain unavailable, as in v1.0.3. Clean-account quarantined
browser-download installation and native Intel hardware are unverified; Intel
runtime checks ran under Rosetta on this Apple Silicon host.

## Verification

- Renderer: 53 test files, 583 tests passed; production typecheck/build passed
  for both installers.
- Backend/integration: 1,603 passed, zero failed, 10 packaged tests skipped in
  the non-opt-in run. Separate installed CLI runs passed 19/19 tests on ARM64 and
  19/19 on Intel, with no failures or skips.
- Package checks: both bundles passed runtime inventory/content, stable identity,
  version 2.0.0, executable/helper architecture, native helper safety and sealed
  deep signatures. Both DMGs passed internal checksum verification and read-only
  mounted runtime/CLI/native-helper/signature checks.
- All 86 packaged runtime files match v1.0.3 byte for byte except the package.json
  version; both CLI launchers are identical. See `runtime-comparison.json`.
- Fresh, canonical V1 and retained legacy V1 synthetic profiles passed real
  packaged startup on both architectures, Dashboard, Settings/Updates 2.0.0,
  secure preload, concurrent read-only CLI queries and normal quit. Settings,
  Markdown, assets, manifests and unmanaged local files remained byte-identical.
  Original fixture profiles and mirrors remained untouched. Native Keychain,
  login writes and Notion requests were blocked by the external test harness.
- Initial basic Intel inspector startup timed out; the stronger fully isolated
  harness passed all three Intel profile cases. No production code changed.

Real production profiles and credentials were not used for these tests.
Evidence, artifact sizes and SHA-256 values are in
[settdoc-2.0.0-evidence](settdoc-2.0.0-evidence/).

## Publication

Release: https://github.com/SetthawutDev/SettDoc-Releases/releases/tag/v2.0.0

Assets: ARM64 and Intel DMGs, SHA256SUMS.txt and release notes. v1.0.3 and all
historical releases are retained. Public README links and checksum values target
v2.0.0; source changes are confined to the stabilization branch.

The existing update checker reports major versions correctly. Apple Silicon
has the existing in-app download action; Intel reports new versions and uses
manual release-page downloads. Publication verification reruns the packaged
checker against the live official endpoint for both 1.0.3 and 2.0.0, downloads
both published DMGs, compares SHA-256 values and mounts the downloaded installers
read-only. The publication record is stored locally under
`code/apps/desktop/release/verification/2.0.0-publication/`.
