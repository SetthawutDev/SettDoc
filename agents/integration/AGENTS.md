# DocNest — Integration

Owned by the project owner.

Responsibilities:
- Shared API contracts
- Root configuration
- Cross-component testing
- Review and integration of approved changes
- GitHub main branch

Integrate only approved work.
Keep main unchanged when integration testing fails.

## Single-checkout stabilization

Use `~/Projects/DocNest` on `stabilization/docnest-v2` for active development.
Frontend/Backend branch refs and `archive/repo-cleanup-01/**` are retained for
history; their former worktrees are retired. Do not recreate isolated source
copies without owner authorization. Coordinate one writer at a time.

The owner authorized UI-RECOVERY-01 as a provisional technical consolidation
baseline. This is not product/design acceptance and does not authorize new
features, redesign, shared-contract changes or promotion to `main`. Keep the
original `main` unchanged until the owner approves that integration separately.
