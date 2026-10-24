# I30 — macOS Packaging Foundation Validation

Final status: **NEEDS_REVIEW**. Required DMG construction/verification could not
complete in this environment. I30 is not marked done.

Base HEAD: `c3b06405605fc37046412ed8e6f1f00f6ef28c4c`, plus this session's changes.
Environment: macOS Darwin arm64, macOS 15.6; Node 20.17.0 for regression checks,
temporary Node 22.22.0 for electron-builder 26.15.3 (requires Node >=22.12).
Preflight: clean `main`, I29 done, host runner owns Git transport.

## Implemented

- Locked electron-builder and the external smoke harness's WebSocket dependency.
  Added build/stage, directory-app, DMG, verification and native smoke scripts.
- Disposable allowlisted production staging preserves local CommonJS imports,
  includes built renderer/preload/menu assets, and excludes repository material,
  tests, credentials, native source and developer dependencies. Runtime code uses
  only bundled local modules, Electron and Node built-ins.
- Explicit target-architecture strict-warning native compilation and lipo checks.
  Helper is executable under Resources/native, outside the unpacked app code tree.
- Production passes Electron packaging state/resources path into helper resolution.
  Missing, non-executable or symlinked helper fails closed; installed mode never
  invokes the compiler or adds an unsafe fallback. Development compilation remains.
- Packaged windows ignore development renderer URLs and retain isolated sandboxed
  preload with Node integration disabled. App state, Keychain and Login Item behavior
  preserve existing platform boundaries/default installed executable resolution.
- Non-release identity `dev.docnest.local`, desktop authoritative version `0.0.0`,
  default icon, unsigned local build, notarization disabled, publishing disabled.
  Native helper is listed as a nested signing binary for future release configuration.
- Packaging documentation: `docs/release/macos-packaging.md`.

## Validation

| Command/check | Result |
| --- | --- |
| Preflight lifecycle/shutdown/login/restart suite | 75 passed, no failures/skips |
| Baseline full engine/integration suite | 622 passed, no failures/skips |
| Baseline and final renderer `test:run` | 236 passed across 29 files each |
| Renderer production build / TypeScript | PASS, repeated through packaging |
| New `desktop-packaging.test.cjs` | 5 passed |
| Final `node --test tests/engine/*.test.cjs tests/integration/*.test.cjs` | 627 passed, no failures/skips |
| CommonJS syntax checks | 99 passed; subsequently edited smoke script rechecked |
| `pack:mac` with Node 22 and temporary Electron/builder caches | PASS: arm64 DocNest.app created |
| Helper compilation/inspection | PASS for arm64 and x64 thin executable helpers |
| App-only artifact verification and helper smoke | PASS: exact staged files, closed imports, metadata, matching arm64 Electron/helper, safe exclusive publication, symlink escape and raw native traversal rejection |
| `dist:mac` | FAIL: hdiutil cannot create DMG in this environment |
| `verify:package` | FAIL: expected DMG absent; app/helper checks pass before this check |
| `smoke:package` | App/helper deterministic checks PASS; native launch VALIDATION_ENVIRONMENT_UNAVAILABLE |
| `git diff --check` | PASS |

The actual arm64 app remains in ignored `code/apps/desktop/release/mac-arm64/DocNest.app`.
No x64 Electron app/DMG or Universal compatibility is claimed. Rebuilds regenerate
staging/helper/renderer from source; DMG byte-for-byte reproducibility is not claimed.

## Blocking DMG limitation

Electron-builder's DMG process failed while creating its temporary writable image:

```text
hdiutil: create failed - Device not configured
plistlib.InvalidFileException: Invalid file
```

Independent minimal control probe:

```sh
hdiutil create -size 10m -fs HFS+ -volname DocNestControl /tmp/docnest-i30-control.dmg
```

also failed with `Device not configured` (exit 1). No DMG was produced. This is not
the queue README's narrow native Electron exception. Required artifact validation
therefore remains incomplete and requires owner review/a capable host environment.
Do not certify I30 until `dist:mac` and `verify:package` pass on that host.

## Native Electron limitation

**VALIDATION_ENVIRONMENT_UNAVAILABLE**, applying only to launch checks.

The isolated packaged launch did not reach inspector/application initialization.
A control probe of the packaged `Contents/MacOS/DocNest --version` exited with
SIGABRT before DocNest behavior could execute. A separate direct probe confirmed
SIGABRT. Live main-window initialization, renderer loading, preload availability
and GUI behavior are unverified. The external smoke harness is provided for a
capable macOS host. No GUI pass or clean-machine certification is claimed.

All runnable deterministic source/tests/build/helper checks pass. Native launch
unavailability alone is not the reason for NEEDS_REVIEW; absent required DMG is.

The build dependency install initially encountered the sandbox's unwritable default
npm cache; a temporary cache resolved it. The current builder rejects Node 20 clearly;
Node 22 is documented and was used successfully. npm audit also reports inherited
Electron/extract-zip advisories (2 high findings); upgrading the established Electron
major was not added to this packaging task. Public-release dependency review remains
required; these artifacts are explicitly non-release.

No production credentials, private Notion access, user mirrors or private fixtures
were used. No signing/notarization credentials were requested. No commit, push,
pull, rebase, merge or branch switch occurred. Only I30 was handled.
