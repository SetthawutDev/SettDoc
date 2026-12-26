/*
 * Purpose: Provides synthetic frontend state for previews and tests without accessing credentials or private documents.
 * Used by:
 *   - apps/desktop/renderer/src/features/add-project/add-project.mock.ts
 *   - apps/desktop/renderer/src/features/change-storage/change-storage.mock.ts
 *   - apps/desktop/renderer/src/features/dashboard/dashboard.mock.ts
 *   - apps/desktop/renderer/src/features/dashboard/dashboard.test.tsx
 *   - apps/desktop/renderer/src/features/detailed-progress/detailed-progress.mock.ts
 *   - apps/desktop/renderer/src/features/detailed-progress/detailed-progress.test.tsx
 *   - apps/desktop/renderer/src/features/menu-bar/menu-bar.mock.ts
 *   - apps/desktop/renderer/src/features/project-details/project-details.mock.ts
 *   - apps/desktop/renderer/src/features/project-details/project-details.test.tsx
 *   - apps/desktop/renderer/src/features/quit-confirmation/quit-confirmation.mock.ts
 *   - apps/desktop/renderer/src/features/remove-project/remove-project.mock.ts
 *   - apps/desktop/renderer/src/features/remove-project/remove-project.test.tsx
 *   - apps/desktop/renderer/src/features/settings/settings.mock.ts
 *   - apps/desktop/renderer/src/features/settings/settings.test.tsx
 *   - apps/desktop/renderer/src/features/update-approval/update-approval.mock.ts
 *   - apps/desktop/renderer/src/test/frontend-service.test.ts
 */
export * from "./createMockFrontendService";
