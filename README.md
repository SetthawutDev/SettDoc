# SettDoc

**Mirror your Notion projects to local Markdown on macOS.**

SettDoc keeps Notion projects in local directories with Markdown files and assets.
Manage your projects in the desktop app, run synchronization on demand, or use
Automatic Sync to keep your mirrors up to date.

[Download](#download-v200) · [Development](#development) ·
[Code map](docs/code-map.md) · [Release notes](docs/release/settdoc-2.0.0-notes.md)

## Features

- **Local Markdown and assets** — mirror Notion content into directories on your Mac.
- **Flexible synchronization** — Full Sync, Incremental Sync, and Refresh Hierarchy.
- **Automatic Sync** — scheduled synchronization with project countdowns.
- **Desktop project management** — manage projects and follow synchronization progress.
- **Read-only CLI** — query local mirrors with the bundled `settdoc` command.

## Screenshots

| Dashboard | Project details |
| --- | --- |
| [![SettDoc dashboard with project sync status](docs/images/dashboard.png)](docs/images/dashboard.png) | [![SettDoc project details with the local mirror hierarchy](docs/images/project-details.png)](docs/images/project-details.png) |
| Manage projects and synchronization from one dashboard. | Browse mirrored pages and view the latest sync results. |

| Add a project | Settings |
| --- | --- |
| [![SettDoc Add Project dialog](docs/images/add-project.png)](docs/images/add-project.png) | [![SettDoc settings for Notion, storage, and background operation](docs/images/settings.png)](docs/images/settings.png) |
| Choose a Notion root page and local destination. | Manage the Notion connection, storage, and startup preferences. |

Select any screenshot to view it at full size.

## Download v2.0.0

Requires **macOS 15.0 or newer**.

| Mac processor | Download |
| --- | --- |
| Apple Silicon (ARM64) | [SettDoc 2.0.0 for Apple Silicon](https://github.com/SetthawutDev/SettDoc-Releases/releases/download/v2.0.0/SettDoc-2.0.0-arm64-local.dmg) |
| Intel (x64) | [SettDoc 2.0.0 for Intel](https://github.com/SetthawutDev/SettDoc-Releases/releases/download/v2.0.0/SettDoc-2.0.0-x64-local.dmg) |

1. Download the installer for your Mac and `SHA256SUMS.txt` from the
   [release page](https://github.com/SetthawutDev/SettDoc-Releases/releases/tag/v2.0.0).
2. In the download directory, verify the installer checksum:

   ```sh
   shasum -a 256 -c SHA256SUMS.txt --ignore-missing
   ```

   Confirm that your installer reports `OK`.
3. Quit SettDoc normally if it is running, then open the DMG and drag
   `SettDoc.app` into Applications. Replace the existing app when upgrading.

> **macOS security:** These builds are ad hoc signed and are not notarized.
> Gatekeeper may require approval through System Settings → Privacy & Security →
> Open Anyway. See the [installation notes](docs/release/settdoc-2.0.0-notes.md#installation)
> for details.

Updates are installed manually. The app checks the public
[SettDoc-Releases repository](https://github.com/SetthawutDev/SettDoc-Releases/releases);
Intel users should download installers directly from the release page.

### Upgrading from DocNest

SettDoc was formerly named DocNest. Version 2.0.0 marks the rebrand and retains
the application behavior of v1.0.3. The application identifier, DocNest profile
directory, Keychain service, and local mirror paths remain unchanged; no profile
migration is required. Keep your existing settings, mirrors, and Keychain items.
Historical DocNest releases remain in their original repository.

## Development

Build and run from source on macOS with **Node.js 22.12 or newer** and the
macOS command-line tools. Install dependencies from the repository root:

```sh
npm --prefix apps/desktop ci
npm --prefix apps/desktop/renderer ci
```

If you have the local development shortcut installed, start the live UI and
desktop backend together:

```sh
settdoc -dev
```

Quit the installed app first. Development uses your existing DocNest profile,
Keychain connection, and real mirrors. UI edits refresh automatically; restart
after backend or native changes. Ctrl+C finishes active writes before stopping
the app.

Validate renderer types with:

```sh
npm --prefix apps/desktop/renderer run typecheck
```

### Developer documentation

| Guide | Contents |
| --- | --- |
| [Code review map](docs/code-map.md) | Entry points, execution flow, file responsibilities, and consumers |
| [macOS packaging](docs/release/macos-packaging.md) | Build and packaging details |

Application entry points live in `apps/`, reusable implementation in `packages/`,
and verification in `tests/`. This repository maintains application source,
tests, and user documentation. Internal planning, agent instructions, QA evidence,
and release provenance are kept privately.

### Private local data

Keep Notion credentials in macOS Keychain. Do not commit tokens, local application
settings, synchronized document mirrors, private keys, or internal audit records.
Examples and test fixtures must use synthetic data.

### Local release preparation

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

Local builds are ad hoc signed and are not notarized. Publication requires
separate owner authorization.
