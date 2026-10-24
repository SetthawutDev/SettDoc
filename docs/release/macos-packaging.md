# DocNest — Local macOS Packaging and Installation

**Status: local validation build only. Not a signed/notarized public release.**

## Build prerequisites

- macOS, Apple Silicon (arm64) or Intel (x64).
- Node.js and npm on the build machine only.
- Apple Command Line Tools (xcrun clang).
- Internet for the pinned Electron and electron-builder packages.

The build targets the current native machine architecture. Universal and cross-architecture builds are intentionally disabled.

## Build commands

From repository root:

~~~bash
npm --prefix code/apps/desktop ci
npm --prefix code/apps/desktop/renderer ci
node --test tests/engine/*.test.cjs tests/integration/*.test.cjs
npm --prefix code/apps/desktop/renderer run test:run
npm --prefix code/apps/desktop run dist:mac
npm --prefix code/apps/desktop run smoke:app
~~~

Packaging performs a production renderer build, stages only production modules with their relative directory layout, compiles the native SafeFilesystem helper, builds the macOS application with pinned electron-builder 26.0.20, and verifies the bundle and helper. The installed app does not require the compiler, Node, npm, or a repository checkout.

For an unpacked app only, run:

~~~bash
npm --prefix code/apps/desktop run pack:mac
~~~

## Generated outputs

- code/apps/desktop/.package-stage/ — disposable production input.
- code/apps/desktop/release/mac*/DocNest.app — installable macOS app.
- code/apps/desktop/release/DocNest-0.0.0-arm64.dmg or DocNest-0.0.0-x64.dmg — local installer, depending on the build host.

Each packaging run clears the generated release directory. These paths are ignored by Git.

## Installing locally

1. Open the locally generated DMG.
2. Drag DocNest.app to Applications.
3. Launch DocNest from Applications.
4. This app is unsigned and not notarized. macOS may warn or block a locally built copy. For your own trusted build, review the blocked app in System Settings → Privacy & Security and use Open Anyway if macOS presents that option. Do not disable Gatekeeper system-wide.
5. App state remains in macOS Application Support. Integration credentials stay in Keychain, outside the app and its installer.

## First-run acceptance test

Use a disposable Notion test page first.

1. Create a Notion integration with read access to the test page and explicitly grant access.
2. In DocNest Settings, enter the integration token and select a writable main storage folder.
3. Add Project using the root Notion page URL, choose Sync Now, and confirm a successful result.
4. Inspect generated root and child-page index.md files, local relative links, attachments and .docnest state.
5. Edit the Notion test page; run Incremental Sync and confirm the local file updates.
6. Test Refresh Hierarchy and Full Sync after adding and moving test child pages.
7. Edit a generated Markdown file locally and confirm that a subsequent sync protects the local change rather than overwriting it without a conflict decision.
8. Quit and relaunch; verify configured projects and latest-run status persist.
9. Confirm the Menu Bar background behavior and check that the app does not depend on a running development server.
10. Check implementation-critical Notion tables, code, diagrams and attachments for unsupported block placeholders or missing source pages.

Coding agents should read the generated Notion mirror as source material, not write into it.

## Validation limits

The automated package verifier checks application metadata, main/renderer/preload/core staging, ASAR existence, app and native-helper architectures, bundled native executable and SafeFilesystem safe mutation/path rejection in a temporary root. It does not certify the app's native GUI, Keychain integration, live Notion connection, or Gatekeeper behavior. These require real local testing before I30 can be marked complete.

## Public-release work remains separate (I31)

An owner-approved final reverse-DNS bundle ID, version, final branded icon, signing for the app and helper, Apple notarization, Gatekeeper verification, and clean-machine installation testing are still required. The local ID dev.docnest.local and version 0.0.0 are explicitly non-release identifiers. Do not commit signing credentials, user content, tokens or personal data.
