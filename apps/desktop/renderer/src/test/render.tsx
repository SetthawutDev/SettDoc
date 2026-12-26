/*
 * Purpose: Presents render behavior and translates user interaction through the renderer's typed service boundary.
 * Used by:
 *   - apps/desktop/renderer/src/app/DocNestApp.conflicts.test.tsx
 *   - apps/desktop/renderer/src/app/DocNestApp.progress.test.tsx
 *   - apps/desktop/renderer/src/app/DocNestApp.removal.test.tsx
 *   - apps/desktop/renderer/src/app/DocNestApp.storage.test.tsx
 *   - apps/desktop/renderer/src/app/interaction-hardening.test.tsx
 *   - apps/desktop/renderer/src/app/navigation-loading.test.tsx
 *   - apps/desktop/renderer/src/app/rel04-feedback.test.tsx
 *   - apps/desktop/renderer/src/app/ui-recovery.test.tsx
 *   - apps/desktop/renderer/src/components/LoadingSurface.test.tsx
 *   - apps/desktop/renderer/src/components/SyncIssues.test.tsx
 *   - apps/desktop/renderer/src/components/page-reveal.test.tsx
 *   - apps/desktop/renderer/src/components/rel02-classification.test.tsx
 *   - apps/desktop/renderer/src/components/rel03-recovery.test.tsx
 *   - apps/desktop/renderer/src/features/add-project/ValidationProgress.test.tsx
 *   - apps/desktop/renderer/src/features/add-project/add-project.test.tsx
 *   - apps/desktop/renderer/src/features/change-storage/change-storage.test.tsx
 *   - apps/desktop/renderer/src/features/dashboard/dashboard-loading.test.tsx
 *   - apps/desktop/renderer/src/features/dashboard/dashboard.test.tsx
 *   - apps/desktop/renderer/src/features/dashboard/project-card-feedback.test.tsx
 *   - apps/desktop/renderer/src/features/detailed-progress/detailed-progress.test.tsx
 *   - apps/desktop/renderer/src/features/menu-bar/menu-bar.test.tsx
 *   - apps/desktop/renderer/src/features/project-details/project-details.test.tsx
 *   - apps/desktop/renderer/src/features/projects/project-sync-status.test.tsx
 *   - apps/desktop/renderer/src/features/quit-confirmation/quit-confirmation.test.tsx
 *   - apps/desktop/renderer/src/features/remove-project/remove-project.test.tsx
 *   - apps/desktop/renderer/src/features/settings/settings-loading.test.tsx
 *   - apps/desktop/renderer/src/features/settings/settings-updates.test.tsx
 *   - apps/desktop/renderer/src/features/settings/settings.test.tsx
 *   - apps/desktop/renderer/src/features/update-approval/update-approval.test.tsx
 *   - apps/desktop/renderer/src/review/frontend-review.test.tsx
 *   - apps/desktop/renderer/src/test/components.test.tsx
 */
import { render, type RenderOptions } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";

function FoundationTestRoot({ children }: { children: ReactNode }) {
  return <div data-theme="dark">{children}</div>;
}

export function renderWithFoundation(ui: ReactElement, options?: RenderOptions) {
  return render(ui, { wrapper: FoundationTestRoot, ...options });
}
