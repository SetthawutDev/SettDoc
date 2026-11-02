# REPO-CLEANUP-01 — Final consolidation report

Result: **PASS — preservation, consolidation, verification and cleanup completed.**

Completed 2026-11-02T19:25:40+07:00. This is a technical repository result. UI-RECOVERY-01 remains **provisional and not owner-approved**. No features or redesign were developed. No remote push, forced update or published release occurred.

## Final repository and commits

- Authoritative repository and sole active development checkout: `/Users/setthawut/Projects/DocNest`.
- Active branch: `stabilization/docnest-v2`.
- Consolidated, tested application source commit: `c6d9a91628e162d91368b1e9cc7562b6b0d5bec1`.
- Single-checkout workflow commit: `dc93916dcf04a90fde9640b3a44348eb16c12e87`.
- Final Git tip is the documentation-only commit containing this report, also identified by `repo-cleanup-01-complete`. Its exact immutable SHA and clean final status are recorded in `/Users/setthawut/DocNest-Backups/20261102-190430-repo-cleanup-01/final-state.json`; the report cannot embed its own commit hash.
- Original `main` remains `c3b06405605fc37046412ed8e6f1f00f6ef28c4c`, unchanged.
- `dev/frontend`, `dev/backend`, `feat/macos-small-widget` and all original remote-tracking refs remain present at their original commits. There is only one registered worktree.

## Permanent backup and restoration evidence

Backup: `/Users/setthawut/DocNest-Backups/20261102-190430-repo-cleanup-01` (owner-only directory, mode 0700).

`RESTORE.md` explains recovery. The backup includes full source files and untracked additions, raw original Git metadata/indexes, healthy all-refs Git bundles, original status and binary patches, archived historical alternatives, documentation drafts, REL snapshots, handoff evidence and separate restricted QA data. Generated dependencies/caches/packages and personal credential paths were excluded from source archives; `docs/release` was explicitly included. Git bundles were never the only preservation mechanism.

Verified evidence:

- 81 source roots, 7199 source entries and 14 raw metadata roots archived and actually extracted in isolation.
- Restored SHA-256 values, modes, sizes/types and symlink targets matched manifests. Sources and refs were stable across backup; no concurrent source mutation was observed.
- Original primary and healthy integration bundles were independently restored; refs matched and full Git integrity checks passed. The healthy integration history includes all **22** commits beyond original main, up to `9101643c54e1569540d2fa45003f8e13475d100b`.
- All **90** historical R05 changes recovered from restored sources; **24** required the audit archive. All **13** sync03 changes recovered. The damaged original R05 metadata was archived raw; it was not trusted for history restoration.
- Separate sensitive QA archive was restored and checked without displaying its data. Its original directory is conservatively retained.
- `source-manifest.json`, `metadata-manifest.json`, `SHA256SUMS.json`, `VERIFIED.json`, `pre-cleanup-consolidated.bundle`, `final-consolidated.bundle`, `FINAL-SHA256SUMS.json` and `final-state.json` provide verification records. The final consolidated bundle is restored/fsck-checked after the report commit.
- The superseded first backup was removed only after proving its source/raw-metadata manifests were a subset of the corrected verified backup.

The primary 30-entry dirty state is preserved as full files, patch/status evidence, archival commit `ed57d1e2ec2d24136a28dd4bcd01bcc4ba89f91c`, and stash recovery layer `04dcdd2823621e5592e2455f7a8222cace1c14f1`. Original main was never committed over or reset.

## Source reconciliation and provenance

Imported the healthy independent R05 history locally into the primary Git object database. Logical local commits preserve:

1. `3a4271eb128db3140e651c1b881cc4f78e04a3c3` — integrated working changes: sync UI/scheduler, reliability and recovery, CLI/read-only storage/query work and packaging.
2. `e03af1fbb4a6c4ba86146773c27f5ce822a47fc4` — provisional UI-INTEGRATE-01 restoration snapshot.
3. `c6d9a91628e162d91368b1e9cc7562b6b0d5bec1` — complete current UI-RECOVERY-01 application source, with two deliberate reconciliations: retain the integration `docs/release/macos-packaging.md` omitted from that copy, and retain primary I30 `needs_review` queue status.
4. `dc93916dcf04a90fde9640b3a44348eb16c12e87` — root and all three component AGENTS instructions updated for one checkout on stabilization, preserving component ownership, safety rules and owner-controlled main/design acceptance.

Every recovery-candidate source file matched before workflow/report documentation edits, except the explicitly retained queue status. The only additional tracked file at application consolidation was the restored packaging guide. All files tracked at the R05 lineage input were accounted for. The 11 primary-only legacy conflict-resolution files were already deleted by the R05 lineage; their source remains in original history, dirty snapshot and permanent archive. They were not blindly overlaid back onto the current contracts. No application production code was changed to make tests pass.

Historical uncommitted R05 visual/performance alternatives, REL rollback variants and documentation drafts remain in durable source snapshots. The UI restoration and recovery stages also have separate archival refs. These alternatives were preserved without treating their implementation or previous QA as owner product approval.

Preserved archival refs:

```text
refs/heads/archive/repo-cleanup-01/integration-working 3a4271eb128db3140e651c1b881cc4f78e04a3c3
refs/heads/archive/repo-cleanup-01/original-dirty-stash 04dcdd2823621e5592e2455f7a8222cace1c14f1
refs/heads/archive/repo-cleanup-01/original/heads/dev/backend a1fb4baead640164181088e7d0535f68c8085ef7
refs/heads/archive/repo-cleanup-01/original/heads/dev/frontend 9be59c110afcc477b714e9a9d0b572593c7b95af
refs/heads/archive/repo-cleanup-01/original/heads/feat/macos-small-widget c3b06405605fc37046412ed8e6f1f00f6ef28c4c
refs/heads/archive/repo-cleanup-01/original/heads/main c3b06405605fc37046412ed8e6f1f00f6ef28c4c
refs/heads/archive/repo-cleanup-01/original/remotes/origin/automation/implementation-queue 2f2f349ac941d104289e2b270100cf647b91535a
refs/heads/archive/repo-cleanup-01/original/remotes/origin/build/mac-installable-app f4bb5e2f854802aee6d7924c7f23d8a106efdbe3
refs/heads/archive/repo-cleanup-01/original/remotes/origin/dev/backend a1fb4baead640164181088e7d0535f68c8085ef7
refs/heads/archive/repo-cleanup-01/original/remotes/origin/dev/frontend 9be59c110afcc477b714e9a9d0b572593c7b95af
refs/heads/archive/repo-cleanup-01/original/remotes/origin/main c3b06405605fc37046412ed8e6f1f00f6ef28c4c
refs/heads/archive/repo-cleanup-01/primary-dirty ed57d1e2ec2d24136a28dd4bcd01bcc4ba89f91c
refs/heads/archive/repo-cleanup-01/r05/feat/r05-sync-ui-03 9101643c54e1569540d2fa45003f8e13475d100b
refs/heads/archive/repo-cleanup-01/r05/integration/r05-sync-ui 9101643c54e1569540d2fa45003f8e13475d100b
refs/heads/archive/repo-cleanup-01/r05/refactor/r04b2-runtime-storage-integration 3da1b7a59033fbc9e3c717be5392f0af76bffe2c
refs/heads/archive/repo-cleanup-01/r05/refactor/r05-ui-simplification 9101643c54e1569540d2fa45003f8e13475d100b
refs/heads/archive/repo-cleanup-01/ui-integrate-01 e03af1fbb4a6c4ba86146773c27f5ce822a47fc4
refs/heads/archive/repo-cleanup-01/ui-recovery-01-reconciled c6d9a91628e162d91368b1e9cc7562b6b0d5bec1
```

## Verification from consolidated primary

Dependencies were reused from the primary after checking installed direct versions and successful `npm ls --depth=0` for desktop and renderer. Node **22.22.1** was reused as an independent executable under ignored `build/toolchain-bin/node`; the shell default Node is 20.17.0. Packaging requires Node >=22.12. Reuse the tested runtime with `PATH="$PWD/build/toolchain-bin:$PATH"` or install a suitable system Node before future packaging.

| Check | Result |
|---|---|
| Full frontend suite | 49 files, **552 passed**, zero failures |
| Full engine + integration suite, serial execution | **1,453 passed**, zero failures; 10 opt-in packaged top-level tests skipped in this default invocation |
| Opt-in installed CLI suite against actual new app | **19 passed**, zero skipped; covers the packaged checks omitted above, including moved bundle, profile isolation, shell/runtime poisoning, bytes/output and helper rejection |
| Renderer typecheck and production build | Passed; 120 modules transformed |
| macOS arm64 application and local DMG build | Passed |
| Package/native-helper/DMG verification | Passed; helper architecture/safety, closed runtime tree, CLI resources and DMG checksum |
| Packaged smoke | Passed; file-based renderer, secure preload, sandbox/context isolation, no renderer Node access, CLI coexistence without extra windows/settings mutation |
| Actual `--qa` packaged launch | Passed; fresh mode-0700 QA root, isolated user-data and QA launch manifest, initialized renderer/preload and CLI coexistence |
| Source and Git integrity | Candidate hashes checked; original refs unchanged; consolidated Git fsck passed; only primary worktree registered |
| Compiled provenance | Renderer dist matches packaged dist byte-for-byte; compiled helper matches packaged helper |

The complete test command lists, elapsed times, outputs, source checks, runtime probe and artifact hashes are retained under `/Users/setthawut/DocNest-Backups/20261102-190430-repo-cleanup-01/verification-evidence/` and locally under ignored `build/repo-cleanup01-evidence/`.

Renderer hashes:

```text
index.html  e528eef1956ee344c8a06fe787e289360bf93300474800661d079afbf9053f6f
assets/index-CSwFu5kG.css  ffeb87a1acf694ab7405e35824d9eaf9dfc1348f5d0878b727cf27280d51422b
assets/index-BkkShxeR.js  6545007ffec864ec1da938bbfd760af925bb29720b97ebf086f0fc616f3c08ab
```

Native helper SHA-256: `51c031393a9126e4a910c07c7391d913848a97df28c6cbd444228ab0ea735eba`.

DMG SHA-256: `2a72e73c331068aea82d0d1993217ad0a9815ae0a1809eed1682f13d6480348d`.

Initial environmental/probe failures were retained as evidence: the sandboxed packaging attempt failed at the runtime download/packaging stage and the approved external retry passed; the external QA probe initially compared `/var` to canonical `/private/var` literally and passed after correcting that probe. No application-source change was made for either retry.

Build artifacts remain under `code/apps/desktop/release/`. Only arm64 was rebuilt/verified in this consolidation session; x64, signing/notarization, live private Notion synchronization and owner visual acceptance were not claimed. Packages are local unsigned validation artifacts, not a certified release. No functional failures remain in the executed checks.

## Cleanup performed

Cleanup ran only after all preservation and verification gates passed. Each inventoried source tree was compared to the restored backup including modes/links immediately before removal; open handles were checked. A consolidated all-refs bundle was restored/fsck-checked before deletion. Clean Frontend/Backend worktrees used `git worktree remove`, preserving their branches. The stale widget administration record was matched and handled specifically, without blanket pruning. Integration and sync03 dependents were removed before their independent/common repositories. Damaged metadata was preserved raw first.

Directories/repositories removed:

```text
/Users/setthawut/Projects/DocNest-Frontend
/Users/setthawut/Projects/DocNest-Backend
/Users/setthawut/Projects/DocNest/.git/worktrees/DocNest-Small-Widget (stale widget registration)
/private/tmp/DocNest-Small-Widget
/private/tmp/docnest-release-qa01
/private/tmp/docnest-r05-integration
/private/tmp/docnest-r05-sync03
/private/tmp/docnest-card-interactions
/private/tmp/docnest-cli01f-node
/private/tmp/docnest-dashboard-reveal
/private/tmp/docnest-global-reveal
/private/tmp/docnest-loading-preview
/private/tmp/docnest-popup-loading-captures
/private/tmp/docnest-pre-v2-snapshots.1ts9Rm
/private/tmp/docnest-progress-popup
/private/tmp/docnest-project-card-captures
/private/tmp/docnest-r03-isolated
/private/tmp/docnest-r04a
/private/tmp/docnest-r04b1
/private/tmp/docnest-r04b1-20261026
/private/tmp/docnest-r04b2-20261026
/private/tmp/docnest-r04b2-test
/private/tmp/docnest-r05
/private/tmp/docnest-r05-audit
/private/tmp/docnest-r05-docs-draft
/private/tmp/docnest-r05-integration.git
/private/tmp/docnest-r06-account-qa-s09f5qhi
/private/tmp/docnest-r06-qa-afe_1p2c
/private/tmp/docnest-rel02-baseline
/private/tmp/docnest-rel03-baseline
/private/tmp/docnest-rel04-baseline
/private/tmp/docnest-release-qa01-artifacts
/private/tmp/docnest-settings-loading-preview
/private/tmp/docnest-ui-integrate-01
/private/tmp/docnest-ui-recovery-01
/private/tmp/docnest-widget-cache
/private/tmp/docnest-widget-native-build
/private/tmp/docnest-widget-view-captures
/private/tmp/docnest-cli01f-npm-cache
/Users/setthawut/DocNest-Backups/20261102-190320-repo-cleanup-01 (superseded backup, verified subset)
```

Historical log/TAP/baseline files and all handoff evidence except the open audit file were removed from temporary storage after verified permanent preservation. The exact removal inventory, including individual ordinary files and retained exceptions, is `/Users/setthawut/DocNest-Backups/20261102-190430-repo-cleanup-01/cleanup-result.json`. No wildcard deletion, hard reset or `git clean -fd` was used.

## Retained items and remaining limitations

| Retained path | Reason |
|---|---|
| `/Users/setthawut/Projects/DocNest` | Authoritative active stabilization checkout, dependencies and newly validated build outputs |
| `/Users/setthawut/DocNest-Backups/20261102-190430-repo-cleanup-01` | Verified permanent preservation archive and isolated restoration evidence; backup repositories are not active development checkouts |
| `/private/tmp/docnest-task-handoffs/REPO-CLEANUP-01-analysis.md` | Still open in owner VS Code; only this file remains in that temporary handoff directory; permanent copy is verified |
| `/private/tmp/docnest-cli01e-demo-OwaiRh` | QA/demo runtime state with uncertain personal sensitivity; separately backed up, deliberately not deleted |

The only remaining immediate `/private/tmp/docnest-*` roots are the last two entries. Neither is a redundant development source checkout. No active temporary DocNest app/build/QA session was found at cleanup. Existing shells/Codex sessions with primary cwd were left running; no unrelated process was terminated.

**Remaining cleanup blockers: none.** The retained audit/editor reference and QA data are intentional safety exceptions. Product/design acceptance of the provisional UI, any future promotion to main and public release qualification remain separate owner decisions.

**Final status: PASS.**
