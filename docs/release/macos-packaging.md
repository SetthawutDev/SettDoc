# DocNest macOS packaging

These artifacts are **not public-release certified**. They use the permanent
`io.github.setthawutdev.docnest` identifier, the version from the desktop package
(currently `1.0.2`), Electron's default icon, no Developer ID signing, and
`notarize: false`. Explicit ad-hoc signing seals the bundle and its nested code;
it provides no Apple developer identity or notarization. No upload or release
publishing occurs.

The bundle identifier follows the repository owner’s existing GitHub namespace. No approved
application icon exists in the checkout; the two menu bar template images are
not application icons. Do not substitute a made-up organization or identity.
See the [V1.0.2 release report](1.0.2-report.md) for current artifact provenance,
verification and distribution limitations.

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

Current distribution is ARM64 only. Intel remains deferred because the preview
installed CLI symlink/PATH check timed out twice under Rosetta. The existing build
pipeline still accepts `x64`; do not distribute it as verified.
Omitting the architecture argument selects the build host's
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
  the four Agent CLI modules, and the four local runtime packages, preserving their relative imports. No runtime
  npm dependencies are needed; React is compiled into the renderer.
- `build/native/<arch>/docnest-safe-filesystem`: strict-warning production helper,
  compiled with explicit `clang -arch arm64` or `-arch x86_64` and verified with lipo.
  Both helpers use explicit `-mmacosx-version-min=15.0`; the app plist declares the
  same minimum. Earlier host-default helpers already required 15.0, despite
  upstream Electron declaring 12.0. Compatibility with macOS 12–14 is unverified.
- `release/mac-arm64/DocNest.app` or `release/mac/DocNest.app`.
- `release/DocNest-1.0.2-<arch>-local.dmg`: simple app and Applications-link layout.
  The verified ARM64 candidate and its `SHA256SUMS.txt` are preserved together
  under `release/1.0.2/`; release preparation reuses that DMG without rebuilding.

The app uses an explicit unpacked `Contents/Resources/app` code tree for inspection;
ASAR is optional, not a security boundary. Its executable helper lives separately
at `Contents/Resources/native/docnest-safe-filesystem`. Packaged mode resolves that
helper exclusively from Electron's resources path, rejects missing/non-executable
files and symlinks, and never compiles or falls back to JavaScript mutations.
Development retains the existing compiler strategy. The identical native source
and SafeFilesystem adapters enforce the existing safety contract.

The executable launcher at `Contents/Resources/bin/docnest` runs the app executable
with a fixed bundled CLI script through Electron Node mode. It resolves its physical
owning bundle, handles spaces and symlinks, clears inherited Node preload/cache/log
configuration and forwards argv through `exec`. It never starts desktop services.
`ELECTRON_RUN_AS_NODE` applies only to the launcher process. Do not export it globally.

Both `afterPack` and `verify:package` check CLI resources, all staged modules,
launcher bytes/executable mode, the actual enabled RunAsNode fuse, architectures and
helper/app deployment declarations. This use of RunAsNode must remain compatible
with release hardening policy. A disabled fuse blocks this CLI distribution; do not
silently re-enable it or start a GUI fallback. ASAR policy remains unchanged.

Installed queries currently require explicit `--state-dir` for production or QA.
Actual Electron appData ignores a temporary HOME override, so Node's home-based
default has not been enabled. See [Agent CLI usage](../implementation/agent-query-cli.md)
for invocation, optional user-owned PATH setup, profile isolation and failure modes.
There is no automatic shell edit, global link, sudo installer or new packaging system.

To run the installed CLI suite after `pack:mac`, use an absolute real app path:

```sh
DOCNEST_PACKAGED_APP=/absolute/path/to/DocNest.app node --test tests/integration/agent-query-cli-packaged.test.cjs
```

It copies the actual app into an isolated path with spaces and tests native-backed
commands over synthetic state. Test both thin app builds where execution is available;
cross-compilation/header checks alone do not certify x64, Rosetta or the lowest OS.
Restricted macOS process inspection may add an Electron startup diagnostic before
the CLI executes. Capture stderr separately; never hide it to claim the JSON contract
passed. Signing, notarization and clean installation remain separate release gates.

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
It also requires the app's resource seal, runs `codesign --verify --deep --strict`
on the final bundle, and independently verifies the external native helper.
The build uses `mac.identity: "-"` and `strictVerify: true` so electron-builder
signs nested frameworks/helpers and seals the finished bundle. `identity: null`
skipped that step and left unsealed linker-generated signatures in both earlier
V1.0.0 and V1.0.1 artifacts. See the
[signature investigation](1.0.1-signature-investigation.md). Corrected V1.0.1
passes signature consistency checks while Gatekeeper still rejects its
untrusted ad-hoc identity; those are separate checks.
`smoke:package` first repeats app/helper verification (no DMG required), then launches the actual packaged binary
with an external inspector harness, configures an isolated profile before startup,
checks the shell, file renderer, preload and security preferences, and exits it.
It seeds only a synthetic empty settings profile and runs a real CLI JSON query
while that desktop is running, checking unchanged settings and window identities.
The external inspector polls retained completion state for renderer work rather
than relying on an inspector-awaited promise across processes.
No test hooks or privileged smoke IPC are included in production. Inspector startup
has a bounded wait and fails if unavailable. It never falls back to a bare installed
app `--version` launch: that may start desktop main, and HOME alone does not isolate
Electron's macOS profile. A missing inspector is an unverified GUI check, not a pass.

Certified public release requires an approved application icon, Developer ID
signing for Electron **and the nested helper** (already listed in `mac.binaries`),
real Apple notarization/stapling, and installation/Gatekeeper/clean-account validation.
The owner intentionally selected distribution without Developer ID or notarization
for this release; missing Developer ID credentials do not block creating the local ARM64 DMG. Future Developer ID signing policy must enable the
appropriate hardened runtime/entitlements. No certificates or release secrets belong
in staging, configuration or logs. The current local build is explicitly ad-hoc
signed throughout, which is not Developer ID certification. A genuine quarantined
browser download and normal user-approved installation in a dedicated macOS QA
account still require acceptance testing. Dependency/security review is also
required before public release.

Builder configuration uses [electron-builder's resource and macOS configuration](https://www.electron.build/docs/api/app-builder-lib.interface.macconfiguration/).
