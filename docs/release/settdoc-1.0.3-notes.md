# SettDoc v1.0.3

DocNest is now SettDoc. This release updates application branding, macOS bundle
and installer names, and the public release-checking endpoint. Synchronization
behavior and existing data formats remain unchanged.

- SettDoc branding throughout the application, menus, dialogs and Settings.
- Apple Silicon (ARM64) and Intel (x64) macOS installers.
- Preferred `settdoc` CLI command with the same read-only commands; `docnest` remains available.
- Update checks use `SetthawutDev/SettDoc-Releases`; installation remains manual.
- Existing profile paths, project data, Markdown mirrors, preferences and Keychain identity are retained.

## Requirements and installation

macOS 15.0 or newer. Download the installer matching your processor:

- Apple Silicon: `SettDoc-1.0.3-arm64-local.dmg`
- Intel: `SettDoc-1.0.3-x64-local.dmg`

Download `SHA256SUMS.txt` alongside the installer. In that directory, run
`shasum -a 256 -c SHA256SUMS.txt --ignore-missing` and require the selected installer to report `OK`.
Quit the application normally, open the DMG, and drag `SettDoc.app` to Applications.
Keep existing settings, mirrors and Keychain items. Confirm Settings shows 1.0.3
and verify your projects before resuming synchronization.

## macOS security notice

The application and nested code are ad hoc signed, without Developer ID signing
or Apple notarization. Gatekeeper may require individual approval. If you trust
the download and verified its checksum, use System Settings → Privacy & Security
→ Open Anyway if offered. Do not disable Gatekeeper globally.
A clean-account quarantined browser-download installation remains unverified.

## Verification

Both architectures passed package metadata, native-helper architecture/safety,
sealed signature, installer checksum, mounted-installer and application startup checks.
Automated renderer, backend/integration, CLI and disposable-profile compatibility
checks passed during release preparation. No real user profile was used for destructive testing.
