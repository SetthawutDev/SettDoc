# SettDoc

Repository: [SetthawutDev/SettDoc](https://github.com/SetthawutDev/SettDoc)

SettDoc (formerly DocNest) is a macOS application that mirrors Notion projects
into local Markdown directories. Version 1.0.3 uses SettDoc branding while keeping
the existing application identifier, DocNest profile directory and Keychain service.
No profile migration is required. Existing local mirror paths remain unchanged.

## Development checkout

- Local directory: `~/Projects/SettDoc`
- Active branch: `stabilization/docnest-v2`
- Read `AGENTS.md` and `agents/integration/AGENTS.md` before making changes.
- Historical branches and archived documentation preserve their original names.

Run development commands from the checkout:

```sh
cd ~/Projects/SettDoc
npm --prefix code/apps/desktop/renderer run dev
```

Validate renderer types with:

```sh
npm --prefix code/apps/desktop/renderer run typecheck
```

## Local release preparation

Build with Node.js 22.12 or newer on macOS:

```sh
npm --prefix code/apps/desktop run dist:mac -- arm64
npm --prefix code/apps/desktop run dist:mac -- x64
npm --prefix code/apps/desktop run verify:package -- arm64
npm --prefix code/apps/desktop run smoke:package -- arm64
```

Artifacts use `SettDoc-1.0.3-<arch>-local.dmg` and contain `SettDoc.app`.
The bundle provides `Contents/Resources/bin/settdoc` as the preferred CLI and
`Contents/Resources/bin/docnest` for existing integrations. Both accept the same
arguments; pass `--state-dir` explicitly. Internal helper names remain unchanged.

Update checks use the public [SettDoc-Releases repository](https://github.com/SetthawutDev/SettDoc-Releases/releases). Historical DocNest releases
remain in their original repository. Local builds are ad hoc signed and are not
notarized. Publication requires separate owner authorization.
