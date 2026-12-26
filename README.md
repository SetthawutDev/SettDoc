# SettDoc

Repository: [SetthawutDev/SettDoc](https://github.com/SetthawutDev/SettDoc)

SettDoc (formerly DocNest) is a macOS application that mirrors Notion projects
into local Markdown directories. Version 2.0.0 is the official major rebranding milestone, with the same application
behavior as v1.0.3. It keeps
the existing application identifier, DocNest profile directory and Keychain service.
No profile migration is required. Existing local mirror paths remain unchanged.

## Download v2.0.0

- [Apple Silicon (ARM64)](https://github.com/SetthawutDev/SettDoc-Releases/releases/download/v2.0.0/SettDoc-2.0.0-arm64-local.dmg)
- [Intel (x64)](https://github.com/SetthawutDev/SettDoc-Releases/releases/download/v2.0.0/SettDoc-2.0.0-x64-local.dmg)
- [Release notes and SHA-256 checksums](https://github.com/SetthawutDev/SettDoc-Releases/releases/tag/v2.0.0)

macOS 15.0 or newer. Builds retain the existing ad hoc signing and are not notarized.

## Reviewing the code

Start with the [code review map](docs/code-map.md) for entry points, execution
flow, file responsibilities, and direct consumers. Application entry points live
in `apps/`, reusable implementation lives in `packages/`, and verification lives
in `tests/`. File headers and focused comments explain responsibilities and safety decisions.

## Development checkout

- Local directory: `~/Projects/SettDoc`
- Active branch: `main`
- Application source, tests, and user documentation are maintained in this repository.
- Internal planning, agent instructions, QA evidence, and release provenance are kept privately.

Run development commands from the checkout:

```sh
cd ~/Projects/SettDoc
npm --prefix apps/desktop/renderer run dev
```

Validate renderer types with:

```sh
npm --prefix apps/desktop/renderer run typecheck
```

## Private local data

Keep Notion credentials in macOS Keychain. Do not commit tokens, local application
settings, synchronized document mirrors, private keys, or internal audit records.
Examples and test fixtures must use synthetic data.

## Local release preparation

Build with Node.js 22.12 or newer on macOS:

```sh
npm --prefix apps/desktop run dist:mac -- arm64
npm --prefix apps/desktop run dist:mac -- x64
npm --prefix apps/desktop run verify:package -- arm64
npm --prefix apps/desktop run smoke:package -- arm64
```

Artifacts use `SettDoc-2.0.0-<arch>-local.dmg` and contain `SettDoc.app`.
The bundle provides `Contents/Resources/bin/settdoc` as the preferred CLI and
`Contents/Resources/bin/docnest` for existing integrations. Both accept the same
arguments; pass `--state-dir` explicitly. Internal helper names remain unchanged.

Update checks use the public [SettDoc-Releases repository](https://github.com/SetthawutDev/SettDoc-Releases/releases). Historical DocNest releases
remain in their original repository. Local builds are ad hoc signed and are not
notarized. Publication requires separate owner authorization.
