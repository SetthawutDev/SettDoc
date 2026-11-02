# R05 integration source inventory

Common source HEAD and integration baseline: `9101643c54e1569540d2fa45003f8e13475d100b`. Both source indexes were clean; all changes were unstaged or untracked.

## Conflict decisions

| Area | Decision |
| --- | --- |
| Dashboard.tsx | Compose countdown insertion with manual/Sync All eligibility. Keep baseline summary and layout; exclude ribbons. |
| sync-coordinator.cjs | Take Source 2 getter; exclude Source 1 profiling. Apply confirmed determining-mode correction. |
| SyncAction.tsx | Transfer split-button implementation, CSS and tests. |
| ProjectCard.tsx | Extract mode callback, latest mode and manual eligibility into baseline card. Exclude unrelated redesign/copy feedback. |
| dashboard.live.ts and types | Extract active mode, explicit mode commands and paused manual eligibility. Exclude resumeAutoSync ribbon command. |
| ProjectDetails.tsx | Take mode/eligibility changes; exclude page reveal class. |
| DetailedProgress.tsx | Extract latest mode and paused Retry eligibility. Exclude overlay/loading rewrite. |
| Existing tests | Preserve baseline checks. Update mode labels and obsolete selector assertions; transfer independent mode/countdown tests. |
| Shared contracts, preload, desktop.d.ts | Existing explicit mode contract retained; one parameterless schedule getter added. No conflicting mode names. |

Source 1 report: `agents/frontend/implementation-run-state.yaml`, `r05_sync_ui` near line 249. Its task path list overlaps earlier changes; it was used as a scope guide, not a whole-file transfer list.

## Complete changed-source inventories

“Extracted/adapted” includes files whose task assertions were carried into focused tests rather than importing unrelated UI assertions.

### docnest-r05: `refactor/r05-ui-simplification`

| File | Decision |
| --- | --- |
| `AGENTS.md` | Excluded: unrelated pre-existing change |
| `agents/backend/backend-run-state.yaml` | Excluded: unrelated pre-existing change |
| `agents/frontend/AGENTS.md` | Excluded: unrelated pre-existing change |
| `agents/frontend/implementation-run-state.yaml` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/main/src/notion-request-queue.cjs` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/main/src/sync-coordinator.cjs` | Excluded profiling; use baseline plus Source 2 getter and scoped fix |
| `code/apps/desktop/main/src/sync-runtime.cjs` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/app/DocNestApp.progress.test.tsx` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/app/DocNestApp.storage.test.tsx` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/app/DocNestApp.tsx` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/app/interaction-hardening.test.tsx` | Task changes extracted/adapted; unrelated portions excluded |
| `code/apps/desktop/renderer/src/components/ActionFeedback.tsx` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/components/DialogShell.tsx` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/components/PathRow.tsx` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/components/SyncAction.tsx` | Integrated task implementation/test |
| `code/apps/desktop/renderer/src/components/index.ts` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/features/add-project/AddProjectController.tsx` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/features/add-project/add-project.test.tsx` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/features/change-storage/ChangeStorageController.tsx` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/features/dashboard/Dashboard.tsx` | Task changes extracted/adapted; unrelated portions excluded |
| `code/apps/desktop/renderer/src/features/dashboard/DashboardController.tsx` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/features/dashboard/ProjectCard.tsx` | Task changes extracted/adapted; unrelated portions excluded |
| `code/apps/desktop/renderer/src/features/dashboard/dashboard.css` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/features/dashboard/dashboard.live.test.ts` | Task changes extracted/adapted; unrelated portions excluded |
| `code/apps/desktop/renderer/src/features/dashboard/dashboard.live.ts` | Task changes extracted/adapted; unrelated portions excluded |
| `code/apps/desktop/renderer/src/features/dashboard/dashboard.mock.ts` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/features/dashboard/dashboard.test.tsx` | Task changes extracted/adapted; unrelated portions excluded |
| `code/apps/desktop/renderer/src/features/dashboard/dashboard.types.ts` | Task changes extracted/adapted; unrelated portions excluded |
| `code/apps/desktop/renderer/src/features/detailed-progress/DetailedProgress.tsx` | Task changes extracted/adapted; unrelated portions excluded |
| `code/apps/desktop/renderer/src/features/detailed-progress/DetailedProgressController.tsx` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/features/detailed-progress/detailed-progress.css` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/features/detailed-progress/detailed-progress.live.ts` | Integrated task implementation/test |
| `code/apps/desktop/renderer/src/features/detailed-progress/detailed-progress.test.tsx` | Task changes extracted/adapted; unrelated portions excluded |
| `code/apps/desktop/renderer/src/features/detailed-progress/detailed-progress.types.ts` | Integrated task implementation/test |
| `code/apps/desktop/renderer/src/features/menu-bar/MenuBarPreview.tsx` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/features/project-details/ProjectDetails.tsx` | Task changes extracted/adapted; unrelated portions excluded |
| `code/apps/desktop/renderer/src/features/project-details/ProjectDetailsController.tsx` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/features/project-details/project-details.live.test.ts` | Integrated task implementation/test |
| `code/apps/desktop/renderer/src/features/project-details/project-details.live.ts` | Integrated task implementation/test |
| `code/apps/desktop/renderer/src/features/project-details/project-details.test.tsx` | Integrated task implementation/test |
| `code/apps/desktop/renderer/src/features/project-details/project-details.types.ts` | Integrated task implementation/test |
| `code/apps/desktop/renderer/src/features/projects/ProjectSyncStatus.tsx` | Integrated task implementation/test |
| `code/apps/desktop/renderer/src/features/projects/project-sync-status.test.tsx` | Task changes extracted/adapted; unrelated portions excluded |
| `code/apps/desktop/renderer/src/features/projects/project-sync.live.ts` | Integrated task implementation/test |
| `code/apps/desktop/renderer/src/features/projects/project-sync.types.ts` | Integrated task implementation/test |
| `code/apps/desktop/renderer/src/features/remove-project/RemoveProject.tsx` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/features/settings/Settings.tsx` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/features/settings/SettingsController.tsx` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/features/settings/settings.css` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/services/useFrontendSnapshot.ts` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/services/useInteraction.ts` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/styles/theme.css` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/test/components.test.tsx` | Integrated task implementation/test |
| `code/packages/storage/src/safe-page-commit.cjs` | Excluded: unrelated pre-existing change |
| `code/packages/storage/src/safe-single-page-commit.cjs` | Excluded: unrelated pre-existing change |
| `code/packages/storage/src/sync-project-storage.cjs` | Excluded: unrelated pre-existing change |
| `code/packages/sync-core/src/asset-retriever.cjs` | Excluded: unrelated pre-existing change |
| `code/packages/sync-core/src/notion-reader.cjs` | Excluded: unrelated pre-existing change |
| `code/packages/sync-core/src/sync-engine.cjs` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/components/LoadingSurface.test.tsx` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/components/LoadingSurface.tsx` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/components/SyncAction.test.tsx` | Integrated task implementation/test |
| `code/apps/desktop/renderer/src/components/loading-surface.css` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/components/page-reveal.test.tsx` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/components/sync-action.css` | Integrated task implementation/test |
| `code/apps/desktop/renderer/src/features/dashboard/AutoSyncRibbon.tsx` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/features/dashboard/DashboardLoading.tsx` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/features/dashboard/SystemRibbon.tsx` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/features/dashboard/dashboard-loading.test.tsx` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/features/dashboard/manual-sync.test.tsx` | Integrated task implementation/test |
| `code/apps/desktop/renderer/src/features/dashboard/manual-sync.ts` | Integrated task implementation/test |
| `code/apps/desktop/renderer/src/features/dashboard/project-card-feedback.test.tsx` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/features/dashboard/system-ribbon.test.tsx` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/features/projects/sync-mode.test.tsx` | Integrated task implementation/test |
| `code/apps/desktop/renderer/src/features/projects/sync-mode.ts` | Integrated task implementation/test |
| `code/apps/desktop/renderer/src/features/settings/SettingsLoading.tsx` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/features/settings/settings-loading.test.tsx` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/services/useFrontendSnapshot.test.ts` | Excluded: unrelated pre-existing change |
| `code/apps/desktop/renderer/src/services/useInteraction.test.ts` | Excluded: unrelated pre-existing change |
| `code/packages/sync-core/src/sync-profile.cjs` | Excluded: unrelated pre-existing change |
| `docs/implementation/optimization-01-safe-filesystem.md` | Excluded: unrelated pre-existing change |
| `docs/implementation/optimization-02-notion-metadata.md` | Excluded: unrelated pre-existing change |
| `docs/implementation/optimization-04-inner-recovery.md` | Excluded: unrelated pre-existing change |
| `docs/implementation/sync-performance-profiling.md` | Excluded: unrelated pre-existing change |
| `tests/engine/notion-metadata-reuse.test.cjs` | Excluded: unrelated pre-existing change |
| `tests/engine/page-commit-performance.test.cjs` | Excluded: unrelated pre-existing change |
| `tests/engine/same-lock-bundle-recovery.test.cjs` | Excluded: unrelated pre-existing change |
| `tests/engine/sync-performance-profile.test.cjs` | Excluded: unrelated pre-existing change |
| `tests/performance/r05-notion-metadata-performance.cjs` | Excluded: unrelated pre-existing change |
| `tests/performance/r05-page-commit-performance.cjs` | Excluded: unrelated pre-existing change |

### docnest-r05-sync03: `feat/r05-sync-ui-03`

| File | Decision |
| --- | --- |
| `code/apps/desktop/main/src/dashboard-ipc.cjs` | Integrated countdown implementation |
| `code/apps/desktop/main/src/sync-coordinator.cjs` | Integrated countdown implementation |
| `code/apps/desktop/preload/src/preload.cjs` | Integrated countdown implementation |
| `code/apps/desktop/renderer/src/desktop.d.ts` | Integrated countdown implementation |
| `code/apps/desktop/renderer/src/features/dashboard/Dashboard.tsx` | Integrated countdown implementation |
| `code/apps/desktop/main/src/sync-schedule.cjs` | Integrated countdown implementation |
| `code/apps/desktop/renderer/src/components/SyncScheduleCountdown.test.tsx` | Integrated countdown implementation |
| `code/apps/desktop/renderer/src/components/SyncScheduleCountdown.tsx` | Integrated countdown implementation |
| `code/apps/desktop/renderer/src/components/sync-schedule-countdown.css` | Integrated countdown implementation |
| `code/apps/desktop/renderer/src/services/sync-schedule.types.ts` | Integrated countdown implementation |
| `code/apps/desktop/renderer/src/services/useSyncSchedule.ts` | Integrated countdown implementation |
| `code/packages/shared-contracts/src/desktop-sync-schedule.cjs` | Integrated countdown implementation |
| `tests/integration/desktop-sync-schedule.test.cjs` | Integrated countdown implementation |

## Preservation evidence

Before/after SHA-256 inventories, Git status, branch and HEAD match for both sources. Audit evidence is in `/tmp/docnest-r05-audit`. Source worktrees were read only. Integration uses `/tmp/docnest-r05-integration.git` as its independent bare backing repository; no source repository metadata was changed.
