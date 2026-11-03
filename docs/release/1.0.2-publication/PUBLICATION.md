# DocNest v1.0.2 publication materials

Status: **prepared locally; not published**. The user authorized preparation
and a local private-source commit only. No push, public README mutation, tag,
release (including draft), or asset upload has been performed.

## Prepared release

- Public repository: `SetthawutDev/DocNest-Releases`.
- Tag: `v1.0.2` (planned only).
- Title: `DocNest v1.0.2`.
- Release body: [1.0.2-notes.md](../1.0.2-notes.md).
- DMG: `code/apps/desktop/release/1.0.2/DocNest-1.0.2-arm64-local.dmg`.
- Checksum asset: [SHA256SUMS.txt](SHA256SUMS.txt), identical to the verified
  installer's adjacent checksum file.
- Public README: [proposed file](README.md), [pinned original](README.before.md),
  and [patch](README.patch). It points to the planned V1.0.2 release and download,
  uses the actual V1.0.2 checksum, and retains links to V1.0.0 and V1.0.1.
- Machine-readable metadata: [release-plan.json](release-plan.json).
- Remote snapshot: [verification.json](verification.json).
- Private-source inclusion scope: [source-scope.json](source-scope.json) and
  [commit-files.txt](commit-files.txt).

The README is a proposal for the public repository; this preparation leaves
its live README unchanged. Only the DMG and SHA256SUMS.txt are planned release
assets. Use the release notes as the body; keep private source, scope records,
and internal reports out of the public binaries repository.

The README patch uses zero-context hunks. After verifying its pinned base,
apply it with `git apply --unidiff-zero` or use the prepared README file.

## Publication handoff

Stop here until publication is explicitly authorized. On a later authorized
run, recheck that v1.0.2 does not exist and that the public README still matches
the recorded base. Reverify the existing artifact digest without rebuilding.
Use the approved public repository main commit for the release tag; do not
push or tag the private application source into the public repository.
Create the release with the prepared title/body and two assets, and apply the
prepared README only under that later authorization. Preserve both earlier
releases, tags, and their assets. No script here performs publication.

The current distribution policy remains macOS 15+, ARM64 only, ad-hoc signing,
no Apple notarization, and manual installation.
