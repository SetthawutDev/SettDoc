# SettDoc 1.0.3 local release preparation

Prepared on 2026-11-05 in `~/Projects/SettDoc`, branch `stabilization/docnest-v2`,
base commit `a30a5e4`. The repository rename and new origin were present before
application changes began. Existing uncommitted instructions, run-state records,
scripts, QA notes and historical release documents were preserved. README changes
build on the pre-existing repository-rename edits.

## Changes and files

The complete task-specific tracked file list is in
[modified-files.txt](settdoc-1.0.3-evidence/modified-files.txt). New release evidence
and harnesses are in `settdoc-1.0.3-evidence/` alongside this report.

Updated public renderer branding, HTML title, navigation, settings, menus, quit
confirmation, notifications, recovery messages, QA window branding, CLI help,
packaging metadata, bundle/executable names, and relevant test assertions.
Internal React symbols, IPC names, npm scopes, environment variables, native
helper names and storage formats retain their existing identities. No design,
shared contract or synchronization behavior was changed.

Desktop and renderer package versions and root lockfile metadata are 1.0.3;
dependency versions are unchanged. The latest historical published release was
DocNest v1.0.2 in `SetthawutDev/DocNest-Releases`; the renamed SettDoc repository
had no releases. No historical release was edited or deleted. Update
checks and validated release/download URLs use `SetthawutDev/SettDoc-Releases`.

## Identity and data compatibility

Retained `io.github.setthawutdev.docnest`. A new identifier could create a new
macOS installation/permission/update identity and alter login-item association.
Keeping the identifier avoids that unnecessary change; ad hoc signatures still
do not provide Developer ID continuity or notarization.

Packaged production launches select the existing `appData/DocNest` userData and
sessionData directories when Electron initially chooses `appData/SettDoc`.
Explicit custom profiles and source development paths remain intact. Selection
runs before services and the single-instance lock. It does not move, copy,
overwrite or delete the old profile. No storage migration is required.

The Keychain service remains `DocNest`; QA service names and private temporary
profile roots retain their existing isolation. Existing project records, mirror
locations, credentials, preferences, automatic-sync settings and recovery files
retain their paths and formats. Native Keychain access was mocked in upgrade
checks; no real credentials were read or modified.

`Contents/Resources/bin/settdoc` is preferred. The existing `bin/docnest` launcher
remains available with identical arguments and behavior. Both require explicit
`--state-dir`. Internal `docnest-safe-filesystem` stays unchanged.

## Artifacts

Paths relative to the checkout:

- `code/apps/desktop/release/mac-arm64/SettDoc.app`
- `code/apps/desktop/release/mac/SettDoc.app` (Intel)
- `code/apps/desktop/release/SettDoc-1.0.3-arm64-local.dmg`
- `code/apps/desktop/release/SettDoc-1.0.3-x64-local.dmg`

Both use the established pipeline, macOS 15 minimum, and ad hoc signing.
[artifacts.json](settdoc-1.0.3-evidence/artifacts.json) records sizes and hashes;
[SHA256SUMS.txt](settdoc-1.0.3-evidence/SHA256SUMS.txt) records installer checksums.

## Verification

Both architectures were rebuilt after correcting the public release endpoint.
The 42 focused update/profile tests, both package and DMG checks, both startup
checks, installed CLI checks and disposable profile upgrade checks passed again.
The broader suites below passed during the preceding branding preparation;
they were not repeated for the endpoint-only correction.


- Final backend/integration suite: 1,603 passed, zero failures, 10 packaged tests skipped in the non-opt-in run. Installed CLI coverage ran separately with 19/19 passes.
- Renderer production typecheck/build passed; 583/583 renderer tests passed.
- CLI source and launcher tests: 77/77 passed.
- Real installed CLI tests: 19/19 passed, including moved bundle, hostile startup,
  explicit-profile isolation and native read-only queries.
- Update/lifecycle tests: 61/61 passed; packaging tests: 7/7 passed.
- QA/profile tests: 9/9 passed, including production profile reuse, session-data
  compatibility, explicit overrides, blank QA isolation and unchanged Keychain service.
- Both architectures passed package metadata, native architecture/helper safety,
  sealed signature verification and DMG checksum checks. Both read-only mounted
  installers passed runtime, launcher, native-helper and signature verification.
- Both architectures launched the packaged Dashboard and Settings with version
  1.0.3, SettDoc application/window names, secure preload and normal quit.
- Fresh, canonical v1 and retained legacy v1 synthetic profiles passed real
  packaged ARM64 startup. Disposable profile copies retained project visibility,
  exact settings bytes, Markdown, assets, manifest and local notes. Original
  fixture profiles and mirrors remained byte-for-byte intact. Real Keychain,
  login writes and Notion requests were blocked in this external harness.

Initial tests exposed old fixture branding and helper build overlap; corrected
assertions and isolated reruns passed. Sandbox restrictions on Electron signing
inspection and disk-image operations were resolved with authorized external runs.
A transient Electron download gateway timeout was retried successfully.

## Release readiness and limits

The owner authorized committing/pushing v1.0.3 source and publishing both installers
to `https://github.com/SetthawutDev/SettDoc-Releases/releases/tag/v1.0.3`.
The application checker now uses the public SettDoc-Releases endpoint.
Backward compatibility with historical DocNest URLs is explicitly unnecessary.
No source integration into main is authorized or performed.
Final public download and update-checking results are recorded locally under
`code/apps/desktop/release/verification/1.0.3-publication/` after publication.

These are ad hoc signed, unnotarized local builds, as before. Gatekeeper prompts,
Keychain authorization prompts and login-item continuity under a renamed bundle
require owner installation acceptance; preserving the identifier and Keychain
service cannot guarantee all macOS permission prompts remain unchanged. Tests
used synthetic profile data and did not launch against the real production profile.
