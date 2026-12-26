/*
 * Purpose: Defines the public exports of the components module without owning a separate lifecycle.
 * Used by:
 *   - apps/desktop/renderer/src/app/interaction-hardening.test.tsx
 *   - apps/desktop/renderer/src/features/add-project/AddProject.tsx
 *   - apps/desktop/renderer/src/features/add-project/AddProjectController.tsx
 *   - apps/desktop/renderer/src/features/add-project/ValidationProgress.tsx
 *   - apps/desktop/renderer/src/features/change-storage/ChangeStorage.tsx
 *   - apps/desktop/renderer/src/features/change-storage/ChangeStorageController.tsx
 *   - apps/desktop/renderer/src/features/change-storage/change-storage.types.ts
 *   - apps/desktop/renderer/src/features/dashboard/Dashboard.tsx
 *   - apps/desktop/renderer/src/features/dashboard/DashboardLoading.tsx
 *   - apps/desktop/renderer/src/features/dashboard/ProjectCard.tsx
 *   - apps/desktop/renderer/src/features/detailed-progress/DetailedProgress.tsx
 *   - apps/desktop/renderer/src/features/project-details/ProjectDetails.tsx
 *   - apps/desktop/renderer/src/features/project-details/ProjectDetailsController.tsx
 *   - apps/desktop/renderer/src/features/project-details/ProjectTree.tsx
 *   - apps/desktop/renderer/src/features/quit-confirmation/QuitConfirmation.tsx
 *   - apps/desktop/renderer/src/features/remove-project/RemoveProject.tsx
 *   - apps/desktop/renderer/src/features/settings/Settings.tsx
 *   - apps/desktop/renderer/src/features/update-approval/UpdateApproval.tsx
 *   - apps/desktop/renderer/src/test/components.test.tsx
 *   - tests/appearance/fixtures.tsx
 */
export * from "./Button";
export * from "./Callout";
export * from "./DialogShell";
export * from "./IconButton";
export * from "./MainWindowShell";
export * from "./Panel";
export * from "./PathRow";
export * from "./ProgressBlock";
export * from "./StatusBadge";
export * from "./SyncAction";
export * from "./ActionFeedback";
export * from "./LoadingSurface";
