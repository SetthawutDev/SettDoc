# Deferred macOS integration — NEEDS_REVIEW

This branch starts at committed `c3b06405605fc37046412ed8e6f1f00f6ef28c4c`.
It intentionally does **not** contain the uncommitted packaging, rate-limit or
validation-progress changes from the main worktree. It does not change desktop
package scripts, merge branches, modify PR #1, sign anything or build a host app.

## Packaging review performed

[PR #1](https://github.com/SetthawutDev/DocNest/pull/1), head
`f4bb5e2f854802aee6d7924c7f23d8a106efdbe3`, was an open draft at review.
It uses `scripts/package-macos.cjs`, `.package-stage`, ASAR and electron-builder
26.0.20. The newer uncommitted main-worktree implementation instead uses
`packaging/build.cjs`, `package-stage`, an unpacked runtime and pinned builder
26.15.3. Both stage the desktop main/preload and existing runtime packages, and
bundle a separate SafeFilesystem helper. Neither is silently selected/merged here.

After those fixes are committed and validated, the owner must integrate the widget
against the selected final pipeline. Review overlaps in `main.cjs`,
`app-lifecycle.cjs` and `sync-runtime.cjs`; retain packaged-helper resolution,
packaged-renderer isolation, rate limiting and validation progress. The widget's
new CommonJS files fit both pipelines' existing runtime source allowlists.

## Identifier and entitlement approval gate

`code/apps/macos-widget/configuration.example.json` deliberately contains null
identifiers and `NEEDS_REVIEW`. No permanent production bundle ID, Team ID, URL
scheme, App Group or signing identity is assigned. A real build configuration must
be explicitly owner-approved before extension preparation. The build rejects
missing/unapproved values and mismatched bundle prefixes.

The owner must approve/register/validate:

- Containing app, widget extension and helper bundle identifiers.
- Developer team, signing identity and any required provisioning profiles.
- Shared App Group and the corresponding entitlements on the extension/helper
  and containing-app entitlement merge.
- Dedicated application URL scheme and the `://open` route.
- Release version and supported architecture/OS validation scope.

The extension and helper templates enable App Sandbox and App Groups. Do not
apply their sandbox entitlements to Electron or the SafeFilesystem helper. Merge
the generated containing-app App Group entitlement with the final Electron
entitlements after review; preserve all existing security and native-helper rules.
Do not disable SIP, Gatekeeper, sandboxing or entitlement checks. Do not create a
Group Containers directory manually to make an unsigned build appear functional.

## Source validation available now

From the temporary widget worktree:

```sh
node --test tests/engine/*.test.cjs tests/integration/*.test.cjs
npm --prefix code/apps/desktop/renderer run test:run
npm --prefix code/apps/desktop/renderer run build
node tests/widget/validate-native.cjs
```

The native validator compiles/link-checks the widget/helper, executes the Swift
schema and atomic-file tests, and verifies configured but unsigned helper access
fails closed. It uses temporary unregistered fixture identifiers only. It never
registers an extension or signs, packages, installs or launches DocNest.

Compile-only validation with explicit output and architecture:

```sh
node code/apps/macos-widget/build.cjs --compile-only --arch arm64 --out /tmp/docnest-widget-compile
```

The build supports `arm64` and `x64`, targets macOS 14.0, uses the selected SDK and
verifies output architecture with lipo. Only arm64 was validated in this task.

## Future extension preparation (not performed in this task)

After identifier approval, prepare the extension using `build.cjs --config
/path/to/approved.json --out /absolute/native-output --arch arm64`. This emits
an unsigned `DocNestWidget.appex`, native helper, bundle metadata, runtime bridge
configuration and separate entitlement plists. The version comes from the desktop
package. Preparing native output alone does not authorize packaging/installation.

`packaging-integration.cjs` exports `widgetPackagingPlan(configuration, output)`.
It produces an additive electron-builder fragment for the chosen future pipeline:

```text
DocNest.app/Contents/
  PlugIns/DocNestWidget.appex/
    Contents/Info.plist
    Contents/MacOS/DocNestWidget
  Resources/
    widget-bridge.json
    native/docnest-widget-bridge
    native/docnest-safe-filesystem       (existing, unchanged)
```

The fragment uses `extraFiles` for `Contents/PlugIns`, `extraResources` for the
helper/configuration, and `mac.extendInfo.CFBundleURLTypes` for app opening.
Merge arrays/maps into the existing packaging configuration rather than replacing
its SafeFilesystem resource, signing-binary list or other Info.plist entries.
Native widget sources/tests and test configuration must not enter production
JavaScript staging. Do not compile a widget/helper at installed runtime.

Configure per-file signing options for the separate entitlement plists. Sign the
bridge helper, the extension bundle and then the containing app using the same
approved team; preserve and sign the existing SafeFilesystem helper correctly.
Do not let a generic Electron signing pass overwrite the extension's sandbox
entitlements. Verify nested signatures, identities, group entitlements, architecture
and any provisioning requirements explicitly. The returned plan remains
`NEEDS_REVIEW`; it is not a complete approved signing/release configuration.

The later owner-controlled validation must test real shared-container publication,
WidgetKit gallery discovery, timeline reload attribution/delivery, missing/corrupt
snapshot fallbacks, all states in Light/Dark and non-full-color modes, normal quit,
crash expiry, login/background operation and actual click-to-open behavior. Follow
Apple's normal extension registration and installation procedures. If registration
or refresh fails, report it; do not force it with private APIs or security bypasses.

No final host packaging, DMG, installation, notarization or release is authorized
by this task. Keep the fourth worktree until its work has been safely committed
and integrated by the owner; remove it only **after successful integration**.
