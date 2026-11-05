# SettDoc v2.0.0

SettDoc v2.0.0 is the official major rebranding milestone. This is a version-only
update from v1.0.3: no features, refactoring, or application behavior changes.

The bundle identifier remains `io.github.setthawutdev.docnest`. The DocNest
profile directory, Keychain service, settings, project records, mirror paths,
Markdown files, assets and storage formats remain unchanged. No migration is required.
Both `settdoc` and `docnest` CLI launchers retain their existing behavior.
Historical releases, including v1.0.3, remain available.

## Installation

Requires macOS 15.0 or newer. Download the installer for your processor:

- Apple Silicon: `SettDoc-2.0.0-arm64-local.dmg`
- Intel: `SettDoc-2.0.0-x64-local.dmg`

Download `SHA256SUMS.txt` alongside the installer, then run
`shasum -a 256 -c SHA256SUMS.txt --ignore-missing` and require your installer to
report `OK`. Quit SettDoc normally, open the DMG and replace SettDoc.app in
Applications. Keep existing settings, mirrors and Keychain items. Settings
should show version 2.0.0. Installation remains manual.

These builds retain ad hoc signing without Developer ID or Apple notarization.
Gatekeeper may require individual approval through System Settings → Privacy &
Security → Open Anyway. A clean-account quarantined browser installation is
not verified. Do not disable Gatekeeper globally.

The update checker continues to use the official SettDoc-Releases endpoint.
Its existing Intel limitation remains: it reports new versions, while the
in-app download action is available only on Apple Silicon. Intel installers
are available directly from this release.
