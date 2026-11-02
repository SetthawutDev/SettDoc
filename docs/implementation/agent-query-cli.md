# DocNest Agent CLI

The CLI reads the selected profile's locally committed mirrors through the existing read-only storage, catalog, page retrieval and keyword search services. It runs without starting Electron, synchronization, recovery, credentials or Notion. It creates no application state and uses no new database, index or runtime dependency.

## Installed application

The macOS package includes `Contents/Resources/bin/docnest`, which uses that app's embedded Node runtime and native helper. It needs no system Node, npm, compiler, checkout, development server or running desktop. Invoke the actual installed app path, including quotes around paths containing spaces:

```sh
"/Applications/DocNest.app/Contents/Resources/bin/docnest" --help
"/Applications/DocNest.app/Contents/Resources/bin/docnest" --version
"/Applications/DocNest.app/Contents/Resources/bin/docnest" --state-dir /absolute/existing/user-data projects --json
"/Applications/DocNest.app/Contents/Resources/bin/docnest" --state-dir /absolute/existing/user-data page 11111111111111111111111111111111
"/Applications/DocNest.app/Contents/Resources/bin/docnest" --state-dir /absolute/existing/user-data search "keyword" --project 22222222222222222222222222222222 --limit 10 --json
```

**Explicit `--state-dir` is required in installed and source queries.** Automatic production-profile selection remains disabled: actual macOS Electron profile observation showed that its appData/userData ignore a temporary HOME override while Node's home lookup follows it. A guessed default would break profile parity. Help and version need no profile. Select the existing application's userData directory; normal production is generally `~/Library/Application Support/DocNest`, and QA uses its existing recorded `<qa-root>/user-data`. No profile is created or selected by scanning or fallback.

The launcher resolves physical bundle paths, supports relative/absolute symlink chains and passes arguments literally. A moved/renamed app works through its new launcher path. Re-create an external symlink after moving its target; a copied standalone launcher is unsupported. Missing launcher/runtime infrastructure fails before JavaScript with `[LAUNCHER_UNAVAILABLE]`, nonzero exit and empty stdout. Missing/unsafe/incompatible helpers fail through the existing `INSPECTION_UNAVAILABLE` CLI contract. Process-launch failures cannot guarantee JSON. Normal JSON command execution still requires empty stderr; restricted macOS process inspection can emit a pre-JavaScript Electron diagnostic and must not be hidden by redirecting all stderr.

For an optional short command, choose **one** user-owned setup after checking `command -v docnest` and any existing destination. Adding the app's `Contents/Resources/bin` to PATH for the current shell is sufficient. Alternatively:

```sh
mkdir -p "$HOME/.local/bin"
ln -s "/Applications/DocNest.app/Contents/Resources/bin/docnest" "$HOME/.local/bin/docnest"
export PATH="$HOME/.local/bin:$PATH"
docnest --state-dir /absolute/existing/user-data projects
docnest --state-dir /absolute/existing/user-data page 11111111111111111111111111111111 --path
docnest --state-dir /absolute/existing/user-data search "keyword" --json
```

`ln -s` deliberately has no overwrite flag. These are optional commands for the user to run; DocNest edits no shell configuration and installs no global command. Remove your symlink separately on uninstall. Configure AI agents with the absolute launcher path and argv arrays; GUI-launched agents may not inherit shell PATH or aliases. Do not export `ELECTRON_RUN_AS_NODE` globally; the launcher sets it only for its own process.

Packages are separate thin arm64 and x64 builds with a common macOS 15.0 deployment declaration. x64 on Apple Silicon needs Rosetta where available; a physical Intel/lowest-OS test is distinct from Rosetta execution. The executing runtime and helper must match. Filesystem/TCC/agent-sandbox permission denial remains a safe query failure; the CLI changes no permissions. Current packages are local, unsigned and not notarized or clean-install certified. See [packaging instructions](../release/macos-packaging.md) for build/verification commands and gates.

## Source development

Run the actual entry point from the integration worktree:

```sh
node code/apps/cli/src/main.cjs --help
node code/apps/cli/src/main.cjs --version
node code/apps/cli/src/main.cjs --state-dir /absolute/existing/user-data projects
node code/apps/cli/src/main.cjs --state-dir /absolute/existing/user-data projects --json
node code/apps/cli/src/main.cjs --state-dir /absolute/existing/user-data page 11111111111111111111111111111111
node code/apps/cli/src/main.cjs --state-dir /absolute/existing/user-data page 11111111111111111111111111111111 --path
node code/apps/cli/src/main.cjs --state-dir /absolute/existing/user-data page 11111111111111111111111111111111 --project 22222222222222222222222222222222 --json
node code/apps/cli/src/main.cjs --state-dir /absolute/existing/user-data search "release notes" --project 22222222222222222222222222222222 --limit 10 --json
node code/apps/cli/src/main.cjs --state-dir /absolute/existing/user-data search -- "-keyword"
```

Use an absolute entry-point path when running from another directory. Commands resolve their code, authoritative desktop version and native helper from the physical module layout, independently of the working directory or PATH. Development queries require macOS arm64/x64 and an existing executable matching the current process architecture at `code/apps/desktop/build/native/<arch>/docnest-safe-filesystem`. Missing, symlinked, nonexecutable or incompatible helpers fail safely. Help and version require no profile or helper; help performs no filesystem inspection.

If the helper has not been built, prepare it separately using the existing build utility before querying:

```sh
node -e 'require("./code/apps/desktop/packaging/build.cjs").buildHelper(process.arch).catch(() => { process.exitCode = 1; })'
```

This explicit operator build requires the macOS SDK/compiler. A query never compiles a helper. No new packaging or helper-build mechanism is introduced.

## Profiles and operands

`--state-dir` selects an existing application **userData** directory, separately from its configured mirror `mainFolder`. Source execution requires explicit selection. For QA, use the existing launch's `<qa-root>/user-data`. The CLI does not create a QA launch, support `--qa`, read a profile environment override or fall back to another profile when the selected one fails. A missing or corrupt profile/settings file is a failure; only a valid empty registry is known empty.

Page IDs must be complete compact or dashed UUIDs, case insensitive. JSON normalizes page UUIDs to compact lowercase. Project filters accept the exact registered identity or its UUID alias; names, folders, URLs and prefixes do not select projects. Search takes one literal phrase, trims only its ends, preserves internal spaces, and rejects controls or more than 512 Unicode code points before trimming. Matching follows the existing case-insensitive raw Markdown/title policy.

Options may appear before or after the command, with `--name value` or `--name=value`. Option-looking string values need the equals form, such as `--project=-legacy-project`. `--` ends option parsing. Duplicate options, unknown options, short aliases and extra operands are errors. `--project` applies to page/search, `--limit` to search and `--path` to page. `--path --json` is invalid: page JSON already includes path and content. `--help` and `--version` cannot combine with JSON; version is standalone. Each command supports `--help` without an operand or profile.

## Output and exits

Human project/search output preserves full IDs and paths and visibly escapes terminal controls, bidi formatting and literal backslashes. Unavailable project rows remain successful discovery data. Missing sync timestamps say history is unknown. Page output is exact verified UTF-8 Markdown bytes, including BOM, Unicode, line endings and final-newline state. Path mode performs the same content verification and prints the exact absolute path followed by LF. Raw page/path transport does not escape stored text. Human errors and incomplete-search diagnostics go to stderr; stdout contains only command data.

JSON emits exactly one compact object followed by LF, with no normal stderr output:

```text
{schemaVersion:1, command, ok, complete, observedAt,
 profile:{selection:"explicit",stateDirectory:canonicalPathOrNull}|null,
 data, warnings:[], error:{code,message,retryable,details}|null}
```

`data` is the explicit existing service projection: `{projects:[...]}`, `{page:{...}}`, or search's query/scope/limit/counts/results. Page JSON includes full content, hash, byte length and verified path. Search hits omit full content. Original strings and null/empty/false fields remain recoverable. Exceptions, settings, manifests, raw buffers and callbacks are never serialized. `observedAt` is attempt/observation completion time, not synchronization time or remote freshness. `profile` is null before selection; selected failures retain the selection with `stateDirectory:null`. Only a successful final snapshot supplies the canonical profile path.

| Exit | Meaning |
| --- | --- |
| 0 | Complete success, complete empty result, project discovery including unavailable rows, help, version |
| 1 | Internal service/CLI failure or non-pipe output failure |
| 2 | Usage/input errors, missing explicit profile selection |
| 3 | Definitive project/page absence or known page without committed output |
| 4 | Ambiguous page; select `--project` |
| 5 | Storage, configuration, helper, safety, content, snapshot, incomplete coverage or resource failure |
| 130 / 143 | Conventional SIGINT / SIGTERM termination status |
| 141 | Closed output pipe |

An incomplete search has `ok:false`, `complete:false`, non-null qualified `data`, `matchedPagesRelation:"at_least"` and `INCOMPLETE_QUERY` with omission records/count/capping. Human output uses “at least” counts and reports omissions on stderr. Complete empty searches exit 0. Total resource or final snapshot failure returns no results: empty human stdout, or JSON `data:null`. A stable individual oversize page may instead be an explicit incomplete-coverage omission. Ambiguity details list only safe project identities/names and whether known choices are exhaustive.

Formatting is buffered before the final returned `assertCurrent()` guard. A failed guard discards prepared paths, bodies and hits. Output waits for stream completion and handles broken pipes without an uncaught stack. Transport interruption can prevent a complete envelope once bytes have started leaving the process.

## Limits and observation boundaries

Search scans its entire selected committed scope even with `--limit 1`. The result limit is decimal 1–100, default 20, and changes retained output rather than scan cost. Coverage and result truncation are independent. The CLI exposes no budget override, retry, automatic narrowing or early prefix result.

Unchanged service limits: 60,000 ms cooperative work time, 10,000 candidate attempts, 512 MiB conservative body work, 8 MiB retained result text, 16 MiB per Markdown body, 4 MiB application JSON and 64 MiB per manifest. Detailed search omissions are capped at 100. Metadata acquisition and required guards can exceed the cooperative deadline; this is not a hard 60-second timeout.

CLI-01D-R1 independent measurements on this host recorded 100-page scoped/global search at 5.398/10.764 seconds, 1,000 scoped pages at 50.977 seconds, and a **1,000-page global resource failure at 91.315 seconds**, before body reading. Those prior measurements exclude this caller's extra final guard and are not new CLI capacity measurements or hardware SLAs. Use explicit `--project` to narrow global scope. A scoped budget failure means that project exceeds current capacity; smaller `--limit` or a rarer phrase does not reduce scanning. The existing long metadata-only-title snippet limitation remains: a fallback excerpt can omit a phrase near the title's end even though the full title and match classification are correct.

Paths and content are verified local observations and may change immediately afterward. There is no permanent path lease, cross-project transaction, asset completeness or current remote Notion freshness/permission guarantee. Later consumers needing trustworthy bytes should request a fresh safe retrieval.

## Validation and packaging status

```sh
node --test tests/engine/agent-query-cli-arguments.test.cjs tests/integration/agent-query-cli.test.cjs
node --test tests/engine/keyword-search.test.cjs tests/engine/page-retrieval.test.cjs tests/engine/project-catalog.test.cjs tests/engine/read-only-project-storage.test.cjs tests/engine/read-only-files.test.cjs
node --test tests/integration/desktop-qa-launch.test.cjs tests/engine/settings-project-registry.test.cjs
```

Tests use trusted runner injection for deterministic resource/guard failures and production-helper child processes over disposable synthetic profiles for real CLI behavior. Offline mutation/import/network/native-operation guards and complete fixture inventories exercise read-only behavior. No production data or credentials are used.

CLI-01F adds the launcher, staging and real-artifact test harness. Packaged default selection remains disabled pending corrected native profile parity in a disposable macOS account. Run installed tests explicitly against a real built application (the ordinary suite skips them without this input):

```sh
DOCNEST_PACKAGED_APP=/absolute/path/to/DocNest.app node --test tests/integration/agent-query-cli-packaged.test.cjs
node --test tests/integration/agent-query-cli-launcher.test.cjs
```

The installed suite copies the app to a temporary path containing spaces/Unicode/metacharacters and uses disposable synthetic profiles. It checks commands, raw/JSON output, exits, helper discovery/failures, profile isolation, poisoned startup variables and optional user-owned symlinks. It does not certify Developer ID signing, notarization, Gatekeeper installation, unsupported OS versions or a production default. Exact implementation-session results and remaining blockers are in `/tmp/docnest-task-handoffs/CLI-01/CLI-01F-implementation.md`.
