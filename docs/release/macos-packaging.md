# Local macOS packaging

These artifacts are **not public-release certified**. They use the temporary
`dev.docnest.local` identifier, desktop package version `0.0.0`, Electron's default
icon, no Developer ID signing, and `notarize: false`. Do not distribute them as a
signed/notarized release. No upload or release publishing occurs.

Build on macOS with Node.js **22.12 or newer**, npm, and Xcode Command Line Tools
(including the macOS SDK, clang, lipo and hdiutil). Install locked build dependencies:

```sh
npm --prefix code/apps/desktop ci
npm --prefix code/apps/desktop/renderer ci
npm --prefix code/apps/desktop run build
npm --prefix code/apps/desktop run pack:mac -- arm64
npm --prefix code/apps/desktop run dist:mac -- arm64
npm --prefix code/apps/desktop run verify:package -- arm64
npm --prefix code/apps/desktop run smoke:package -- arm64
```

Replace `arm64` with `x64` for Intel. Omitting the argument selects the build host's
Node architecture. Universal builds are rejected. Smoke launch requires a macOS
session capable of running the target Electron architecture (Rosetta for x64 on
Apple Silicon). Tests compile and inspect both thin helper architectures; artifact
verification checks that both Electron and the helper match the selected target.

`pack:mac` and `dist:mac` each rebuild the production renderer (including TypeScript
checks), compile the helper, regenerate staging, then invoke electron-builder.
`stage:mac` runs the same preparation without creating an app. The Electron version
comes from the desktop lockfile. The desktop package version is copied into staged
metadata, from which Electron, Settings, the bundle and artifact name derive.
Development still uses `npm --prefix code/apps/desktop start`.

Disposable, Git-ignored outputs under `code/apps/desktop`:

- `package-stage/`: allowlisted main/preload, menu assets, renderer production output,
  and the four local runtime packages, preserving their relative imports. No runtime
  npm dependencies are needed; React is compiled into the renderer.
- `build/native/<arch>/docnest-safe-filesystem`: strict-warning production helper,
  compiled with explicit `clang -arch arm64` or `-arch x86_64` and verified with lipo.
- `release/mac-arm64/DocNest.app` or `release/mac/DocNest.app`.
- `release/DocNest-0.0.0-<arch>-local.dmg`: simple app and Applications-link layout.

The app uses an explicit unpacked `Contents/Resources/app` code tree for inspection;
ASAR is optional, not a security boundary. Its executable helper lives separately
at `Contents/Resources/native/docnest-safe-filesystem`. Packaged mode resolves that
helper exclusively from Electron's resources path, rejects missing/non-executable
files and symlinks, and never compiles or falls back to JavaScript mutations.
Development retains the existing compiler strategy. The identical native source
and SafeFilesystem adapters enforce the existing safety contract.

Installed execution requires no Node, npm, compiler, checkout or server. Packaged
windows ignore `DOCNEST_RENDERER_URL`, load built files and the sandboxed preload,
and preserve context isolation with Node integration disabled. Mutable application
state remains in Electron's macOS `userData`; project mirrors stay at the selected
storage location. Credentials stay in macOS Keychain through the existing adapter.
Start at Login retains Electron's application-default executable resolution; no
repository or development Electron path is supplied.

`verify:package` checks exact staged contents, closed imports, known secret markers,
metadata, executable architectures, DMG integrity, and safe publication plus native
escape rejection in temporary fixtures using the helper from the app itself.
`smoke:package` first repeats app/helper verification (no DMG required), then launches the actual packaged binary
with an external inspector harness, configures an isolated profile before startup,
checks the shell, file renderer, preload and security preferences, and exits it.
No test hooks or privileged smoke IPC are included in production. A control probe
that aborts for Electron `--version` is reported as
`VALIDATION_ENVIRONMENT_UNAVAILABLE`; it does not certify native GUI behavior.

I31 must supply an approved stable public bundle identifier, release version and
icon, configure Developer ID signing for Electron **and the nested helper** (already
listed in `mac.binaries`), perform real Apple notarization/stapling, and validate
installation/Gatekeeper/clean-account operation. Signing policy must enable the
appropriate hardened runtime/entitlements. No certificates or release secrets belong
in staging, configuration or logs. The current local build is explicitly unsigned;
Apple Silicon tooling may apply ad-hoc signatures internally, which are not Developer
ID certification. Dependency/security review is also required before public release.

Builder configuration uses [electron-builder's resource and macOS configuration](https://www.electron.build/docs/api/app-builder-lib.interface.macconfiguration/).
