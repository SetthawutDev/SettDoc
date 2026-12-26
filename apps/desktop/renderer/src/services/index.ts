/*
 * Purpose: Defines the public exports of the services module without owning a separate lifecycle.
 * Used by:
 *   - apps/desktop/renderer/src/features/add-project/AddProjectController.tsx
 *   - apps/desktop/renderer/src/features/add-project/add-project.types.ts
 *   - apps/desktop/renderer/src/features/change-storage/ChangeStorageController.tsx
 *   - apps/desktop/renderer/src/features/change-storage/change-storage.types.ts
 *   - apps/desktop/renderer/src/features/dashboard/DashboardController.tsx
 *   - apps/desktop/renderer/src/features/dashboard/ProjectCard.tsx
 *   - apps/desktop/renderer/src/features/dashboard/dashboard.types.ts
 *   - apps/desktop/renderer/src/features/detailed-progress/DetailedProgressController.tsx
 *   - apps/desktop/renderer/src/features/detailed-progress/detailed-progress.types.ts
 *   - apps/desktop/renderer/src/features/menu-bar/MenuBarController.tsx
 *   - apps/desktop/renderer/src/features/menu-bar/menu-bar.types.ts
 *   - apps/desktop/renderer/src/features/project-details/ProjectDetails.tsx
 *   - apps/desktop/renderer/src/features/project-details/ProjectDetailsController.tsx
 *   - apps/desktop/renderer/src/features/project-details/ProjectTree.tsx
 *   - apps/desktop/renderer/src/features/project-details/project-details.types.ts
 *   - apps/desktop/renderer/src/features/quit-confirmation/QuitConfirmationController.tsx
 *   - apps/desktop/renderer/src/features/quit-confirmation/quit-confirmation.types.ts
 *   - apps/desktop/renderer/src/features/remove-project/RemoveProject.tsx
 *   - apps/desktop/renderer/src/features/remove-project/RemoveProjectController.tsx
 *   - apps/desktop/renderer/src/features/remove-project/remove-project.types.ts
 *   - apps/desktop/renderer/src/features/settings/SettingsController.tsx
 *   - apps/desktop/renderer/src/features/settings/settings.types.ts
 *   - apps/desktop/renderer/src/features/update-approval/UpdateApprovalController.tsx
 *   - apps/desktop/renderer/src/features/update-approval/update-approval.types.ts
 *   - apps/desktop/renderer/src/mocks/createMockFrontendService.ts
 *   - apps/desktop/renderer/src/review/FrontendReviewApp.tsx
 */
export * from "./FrontendService";
export * from "./useFrontendSnapshot";
export * from "./useInteraction";
