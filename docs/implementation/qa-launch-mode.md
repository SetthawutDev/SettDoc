# Isolated QA launch

From the R05 checkout:

```bash
npm --prefix code/apps/desktop run build
npm --prefix code/apps/desktop run start:qa
```

`start:qa` runs the real Electron application with `--qa`. Before loading service modules or acquiring the instance lock, the entry point creates a fresh private `docnest-qa-*` directory under the system temporary directory. It selects and verifies separate Electron user-data, session-data, log and crash directories. Verification failure aborts startup; there is no production fallback.

The terminal prints the profile and its unique Keychain service (`DocNest QA docnest-qa-*`). The same QA credential store is used by Settings, Add Project and synchronization. Production keeps the existing `DocNest` service identity.

The fresh profile contains an empty mirror directory, no projects, no Notion connection, and globally paused automatic work. No existing settings, credentials or mirrors are copied or read. Use only a separate QA integration and synthetic pages when beginning manual tests. Resume work explicitly in Settings when ready.

The window is titled **DocNest QA — isolated profile**. Start at Login is unavailable in QA mode: neither startup reconciliation nor the Settings command accesses or modifies the normal login-item preference. QA loads the built renderer rather than a development URL.

Each QA launch creates a new profile. Closing the window follows the normal macOS hide-to-menu behavior; use Quit → Quit and Stop Syncing to terminate. QA data and any QA Keychain item are retained for inspection and are never automatically deleted. Normal `npm --prefix code/apps/desktop start` remains unchanged.
