# I30 — macOS Packaging Foundation

## Preflight

Before editing:

```bash
git status
git branch --show-current
git pull --ff-only origin main
```

Confirm:

- I29 is complete.
- branch is `main`.
- working tree is clean.
- I27–I29 validation remains green.

Read:

```text
AGENTS.md
agents/integration/AGENTS.md
agents/integration/implementation-queue/I26-full-core-system-testing.md
agents/integration/implementation-queue/I27-macos-app-lifecycle-and-menu-bar.md
agents/integration/implementation-queue/I29-persistence-and-restart-recovery.md
```

I30 was prepared before I27–I29 executed.

Therefore:

```text
current post-I29 implementation
> assumptions in this prompt
```

Inspect before changing:

- `code/apps/desktop/package.json`;
- Electron main entry;
- preload entry;
- renderer production build;
- local package dependency layout;
- native SafeFilesystem helper loading/building;
- Start at Login lifecycle;
- app state paths;
- any release/build configuration introduced by I27–I29.

If packaging requires changing an established product or filesystem safety rule:

```text
NEEDS_REVIEW
```

---

# Goal

Create a reproducible macOS packaging foundation that turns the tested DocNest source tree into a self-contained desktop application.

Required development/release pipeline:

```text
tested source
→ renderer production build
→ production runtime staging
→ architecture-correct SafeFilesystem helper
→ Electron packaging
→ DocNest.app
→ DMG
```

The installed application must run without:

```text
Node.js
npm
Xcode
Command Line Tools
clang
repository checkout
development server
```

Final Developer ID signing, Apple notarization, public distribution, final bundle identity, and final branded icon belong to I31.

---

# 1. Use electron-builder

Configure the existing desktop application to package with:

```text
electron-builder
```

Do not introduce a second packaging framework.

Add only the dependencies/scripts required for production packaging.

Keep ordinary development:

```bash
npm start
```

or its post-I29 equivalent functional.

---

# 2. Packaging scripts

Provide clear desktop-package scripts for at least:

```text
production renderer build
packaged .app / directory build
DMG build
packaging smoke validation
```

Example intent:

```text
npm run build
npm run pack:mac
npm run dist:mac
npm run verify:package
```

Exact names may follow the existing repository conventions.

Do not make a public GitHub Release automatically.

Do not upload artifacts anywhere in I30.

---

# 3. Production runtime must be self-contained

The packaged app must contain every production runtime module it needs.

Current source layout contains dependencies outside:

```text
code/apps/desktop/
```

including:

```text
code/packages/*
```

The package must not depend on repository-relative files that are absent after installation.

Use one coherent approach, such as:

```text
production staging tree
```

or an equivalently explicit bundle.

Do not duplicate source manually into a second maintained codebase.

Generated staging output must be disposable and reproducible.

---

# 4. Preserve module boundaries

Packaging may stage/bundle modules, but must not redesign:

- Sync Core;
- Storage/Safety;
- macOS Platform adapters;
- desktop main process;
- preload security boundary;
- renderer contracts.

The source repository remains authoritative.

Generated packaging files are build output, not another implementation source.

---

# 5. Build a production staging tree

If using staging, create it entirely from source/build outputs.

A valid structure may conceptually resemble:

```text
package-stage/
├── package.json
├── apps/
│   └── desktop/
│       ├── main/
│       ├── preload/
│       └── renderer/dist/
└── packages/
    ├── sync-core/
    ├── storage/
    ├── platform-macos/
    └── required shared contracts/modules
```

The exact layout is implementation-defined, but existing relative module relationships must resolve correctly.

Staging must exclude irrelevant repository material such as:

```text
.git
agents/
views/
design calibration material
tests/
temporary fixtures
coverage
developer logs
credentials
local state directories
```

Never package secrets.

---

# 6. Native SafeFilesystem helper is a packaged runtime dependency

Current development runtime compiles:

```text
docnest-safe-filesystem.c
```

using:

```text
/usr/bin/xcrun clang
```

This is acceptable for development/testing but **not** for an installed production application.

For packaged production:

```text
build time
→ compile SafeFilesystem helper

package time
→ include executable helper

runtime
→ execute packaged helper
```

The installed app must never invoke a compiler to make the helper.

---

# 7. Architecture-correct native helper

Compile the SafeFilesystem helper for the same architecture as the packaged Electron application.

At minimum:

```text
arm64 package
→ arm64 helper

x64 package
→ x64 helper
```

Do not claim Universal compatibility unless both application and helper are actually built and validated as Universal.

Do not copy a host-architecture helper into an artifact targeting another architecture.

Use the macOS SDK/compiler during the **build**, not on the user's machine.

Preserve the existing strict compiler warnings where practical:

```text
-Wall
-Wextra
-Werror
-Wpedantic
-Wconversion
-Wshadow
-Wformat=2
-Wstrict-prototypes
-Wmissing-prototypes
```

---

# 8. Packaged helper location

Store the helper outside ASAR where it can safely execute.

For example, use an appropriate:

```text
Contents/Resources/...
```

location managed by electron-builder.

Production runtime must resolve the helper from the packaged application resources.

Do not derive the packaged helper location from the original Git checkout.

The helper must remain executable.

---

# 9. Development vs packaged helper resolution

Use an explicit runtime distinction.

Conceptually:

```text
if packaged:
    use bundled helper
else:
    use current development/test helper strategy
```

Use Electron/application packaging state or another reliable production boundary.

Do not fall back to compiling a missing helper in a packaged app.

If the packaged helper is absent or invalid:

```text
fail safely
```

Do not silently switch to unsafe filesystem operations.

---

# 10. Preserve SafeFilesystem security

Packaging must not weaken any I26/I29 guarantees.

The packaged helper must continue to enforce the same:

- root boundaries;
- identity checks;
- exclusive publication/moves;
- durability evidence;
- safe managed mutations;
- transaction recovery.

Do not add a JavaScript filesystem fallback merely because packaging is inconvenient.

---

# 11. Renderer production build

Package only the production renderer output.

The installed app must load:

```text
renderer/dist/index.html
```

or the correct post-I28 production equivalent.

It must not require:

```text
Vite dev server
localhost
DOCNEST_RENDERER_URL
development review app
Stitch resources
```

Development URL behavior may remain available only in development.

---

# 12. Preload packaging

Ensure the production preload script is included and loaded from the packaged application.

Preserve:

```text
contextIsolation = true
nodeIntegration = false
sandbox = true
```

or the post-I29 security-equivalent configuration.

Do not expose Node or arbitrary filesystem capability to the renderer.

---

# 13. Application state remains external

Packaging must not redirect mutable state into the application bundle.

Continue using the appropriate macOS application-data location for:

```text
settings
latest-run state
migration recovery state
other app-owned persistence
```

User project mirrors remain at the user-selected main storage folder.

The packaged `.app` must be treated as immutable.

---

# 14. Keychain behavior

Do not package credentials.

The installed application must continue to use:

```text
macOS Keychain
```

through the existing credential adapter.

No Notion token may be written into:

- package staging;
- app bundle;
- DMG;
- configuration committed to Git;
- build logs.

---

# 15. Start at Login compatibility

I27's Start at Login behavior must continue to reference the installed application correctly.

Packaging must not hard-code a development Electron executable path.

Validate that application identity/path handling uses the packaged app when running packaged.

Do not redesign Start at Login.

---

# 16. Local packaging identity

I30 is a packaging-foundation task, not the final public identity decision.

The repository currently does not establish an owner-approved final reverse-DNS bundle identifier.

Therefore:

- do not pretend a temporary identifier is the final public identifier;
- allow local packaging validation with an explicitly development/non-release identifier if required;
- clearly mark it as non-release;
- final stable bundle identifier must be supplied/approved in I31 before public signing/notarization.

Do not use Electron's default identifier as though it were production identity.

If implementation tooling cannot cleanly separate local validation identity from final release identity:

```text
NEEDS_REVIEW
```

---

# 17. Version handling

Current desktop package version is:

```text
0.0.0
```

Do not invent a public v1 release number in I30.

Ensure package metadata has one authoritative version source that:

```text
Electron app version
Settings displayed version
.app bundle version
DMG artifact version
```

can derive from consistently.

Local packaging may retain a clearly non-release development version.

I31 owns final release-version selection.

---

# 18. App icon

No owner-approved production `.icns` asset currently exists in the repository baseline.

Do not fabricate a new brand/logo in I30.

Local packaging may use non-release/default packaging appearance as necessary.

Document that a final approved icon is required before I31 can certify public distribution.

Do not claim the resulting artifact is release-ready while using a placeholder/default icon.

---

# 19. Signing configuration boundary

Prepare the build structure so I31 can sign nested executable code correctly.

This includes awareness that the application contains:

```text
Electron application
+
SafeFilesystem executable helper
```

Do not commit certificates.

Do not commit:

- Developer ID private keys;
- `.p12` files;
- certificate passwords;
- Apple Account passwords;
- app-specific passwords;
- App Store Connect private keys.

I30 does not require access to signing credentials.

Unsigned/ad-hoc local validation must be clearly distinguished from a distributable Developer ID build.

---

# 20. Notarization boundary

Do not claim notarization in I30.

Do not fake notarization success.

Packaging configuration may leave a clean extension point for I31, but:

```text
notarized = false
```

until Apple actually accepts the signed artifact.

No credential-dependent notarization command belongs in mandatory I30 validation.

---

# 21. DMG

Generate a deterministic local DMG containing the packaged DocNest application.

Keep the DMG layout simple.

At minimum:

```text
DocNest.app
```

should be installable by copying it to Applications.

Do not spend I30 on elaborate branding/background artwork.

Do not add bundled third-party installers.

---

# 22. Build output hygiene

Generated outputs must be ignored by Git.

Examples:

```text
package-stage/
dist/
release/
native build artifacts
DMGs
.app bundles
```

according to chosen repository layout.

Do not commit generated Electron binaries.

Do not commit downloaded Electron distributions.

---

# 23. Packaging verification

Add automated/static verification where practical.

Verify the packaged artifact contains:

```text
main process
preload
renderer dist
required production packages
SafeFilesystem helper
package metadata
```

Verify it does **not** depend on:

```text
source repository path
node_modules from developer machine
Vite dev server
xcrun/clang at runtime
test fixtures
private credentials
```

---

# 24. Clean-machine runtime requirement

The production `.app` must be capable of launching and reaching the normal DocNest application shell on a clean macOS account without:

```text
Node
npm
Xcode
Command Line Tools
local repo
Vite
```

I30 may use a controlled local smoke test rather than claiming full clean-machine release certification.

Full installation/Gatekeeper/notarization validation belongs to I31.

---

# 25. Packaged SafeFilesystem smoke test

Validate the bundled helper from the package itself.

The smoke test should prove:

```text
packaged app/helper path resolves
helper executes
safe operation succeeds inside an isolated temporary root
unsafe escape is rejected
```

Do not operate on user project data during package validation.

Use temporary fixtures only.

---

# 26. Packaged app smoke launch

Launch the packaged `.app` in a controlled test environment.

Verify at minimum:

```text
process starts
main window/runtime can initialize
renderer loads from packaged files
preload API is available
no dev server is required
native helper is resolvable
```

Then terminate it through a safe test mechanism.

Do not connect to a private Notion workspace.

Do not require production credentials.

---

# 27. Preserve I18–I29 behavior

Do not alter:

- sync semantics;
- conflict behavior;
- storage ownership;
- removal safety;
- migration recovery;
- latest-run persistence;
- application lifecycle;
- Menu Bar semantics;
- system appearance;
- project/UI flows.

Packaging fixes may adjust file/resource resolution only as necessary.

If packaging exposes a genuine implementation defect, make the smallest compatible fix with regression coverage.

If fixing it changes product behavior:

```text
NEEDS_REVIEW
```

---

# Tests

Add focused coverage for at least:

## Package construction

1. staging contains required runtime code;
2. staging excludes tests/design/agent material;
3. renderer production output exists before package;
4. preload is included;
5. local package dependencies resolve from staging;
6. no development URL is required by packaged mode.

## Native helper

7. helper builds for requested target architecture;
8. helper artifact is executable;
9. helper is packaged outside ASAR;
10. packaged runtime resolves bundled helper;
11. packaged runtime never invokes compiler;
12. absent packaged helper fails closed;
13. helper safe-path behavior remains intact.

## Metadata

14. app name is DocNest;
15. app version uses the authoritative package version;
16. local identifier is clearly non-release unless final identity is supplied;
17. no secret metadata is embedded.

## Runtime

18. packaged renderer loads;
19. preload security configuration remains active;
20. app-owned mutable state remains outside bundle;
21. Keychain adapter remains external to package data;
22. Start at Login does not resolve to development Electron path.

## Artifacts

23. `.app` is created;
24. DMG is created;
25. generated artifacts are ignored by Git;
26. artifact inspection finds no credentials or known private fixture data.

Do not turn packaging tests into brittle byte-for-byte artifact snapshots.

---

# Validation

First run all existing regression validation required after I29.

Then package from a clean repository state.

Required sequence should effectively cover:

```text
renderer build
backend/core tests
renderer tests
typecheck
CommonJS checks
native tests
native production-helper build
production staging
.app packaging
DMG packaging
package verification
packaged helper smoke test
packaged app smoke launch
```

At minimum rerun:

```bash
node --test tests/engine/*.test.cjs tests/integration/*.test.cjs
npm --prefix code/apps/desktop/renderer run test:run
npm --prefix code/apps/desktop/renderer run build
```

plus the new packaging commands.

No release credentials are required.

Do not skip packaging validation while marking I30 done.

---

# Deliverable documentation

Add a concise release-packaging document, for example:

```text
docs/release/macos-packaging.md
```

Document:

- prerequisites for building;
- package commands;
- artifact locations;
- architecture handling;
- native helper build strategy;
- difference between local unsigned/ad-hoc artifacts and public signed artifacts;
- current missing public-release requirements.

Do not include credentials.

---

# I30 completion criteria

I30 is complete only when:

```text
source
→ reproducible production build
→ self-contained DocNest.app
→ local DMG
→ packaged helper works
→ app launches without development dependencies
```

and the artifact is explicitly identified as **not yet public-release certified**.

Expected commit:

```text
build(desktop): add self-contained macOS packaging
```

When validation passes:

```text
I30 → done
```

Push `main`.

Stop after I30.

Do not start I31 automatically unless it is separately queued and approved.

---

# Out of scope

Do not implement:

- final public bundle identifier;
- final app icon/brand asset;
- Developer ID credential provisioning;
- actual Apple notarization submission;
- public GitHub Release publishing;
- Homebrew distribution;
- automatic updater;
- update installation;
- release-channel design;
- Sparkle;
- Mac App Store packaging;
- Windows/Linux packages;
- new product features.
