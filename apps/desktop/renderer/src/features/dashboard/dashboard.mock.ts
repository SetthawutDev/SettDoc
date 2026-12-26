/*
 * Purpose: Provides synthetic dashboard state for previews and tests without accessing credentials or private documents.
 * Used by:
 *   - apps/desktop/renderer/src/app/navigation-loading.test.tsx
 *   - apps/desktop/renderer/src/components/SyncScheduleCountdown.test.tsx
 *   - apps/desktop/renderer/src/components/page-reveal.test.tsx
 *   - apps/desktop/renderer/src/components/sync-ui-integration.test.tsx
 *   - apps/desktop/renderer/src/features/dashboard/dashboard-loading.test.tsx
 *   - apps/desktop/renderer/src/features/dashboard/dashboard.test.tsx
 *   - apps/desktop/renderer/src/features/dashboard/index.ts
 *   - tests/appearance/fixtures.tsx
 *   - tests/appearance/r05-sync-ui-fixture.tsx
 *   - tests/appearance/ui-integrate-01-fixture.tsx
 *   - tests/appearance/ui-recovery-01-fixture.tsx
 */
import { createMockFrontendService } from "../../mocks";
import type { DashboardService, DashboardSnapshot } from "./dashboard.types";

export const dashboardMockSnapshot: DashboardSnapshot = {
  connection: "connected",
  background: "running",
  storage: "available",
  projects: [
    {
      key: "core-engineering-handbook",
      title: "Core Engineering Handbook",
      localPath: "~/Documents/DocNest/core-engineering-handbook",
      activity: "syncing",
      condition: "normal",
      progress: {
        kind: "determinate",
        completed: 142,
        total: 210,
        stage: "Updating local documents",
      },
      latestRun: {
        outcome: "success",
        when: "Yesterday at 4:15 PM",
        counts: { successful: 208, skipped: 2, failed: 0 },
      },
      cancelable: true,
    },
    {
      key: "design-operations",
      title: "Design Operations",
      localPath: "~/Documents/DocNest/design-operations",
      activity: "idle",
      condition: "normal",
      latestRun: {
        outcome: "success",
        when: "Today at 9:42 AM",
        counts: { successful: 96, skipped: 4, failed: 0 },
      },
    },
    {
      key: "marketing-knowledge-base",
      title: "Marketing Knowledge Base",
      localPath: "~/Documents/DocNest/marketing-knowledge-base",
      activity: "idle",
      condition: "normal",
      latestRun: {
        outcome: "failed",
        when: "Monday at 2:30 PM",
        counts: { successful: 372, skipped: 6, failed: 12 },
        explanation: "Some pages could not be updated. Existing local files were retained.",
        retryAvailable: true,
      },
    },
  ],
};

export const dashboardMockService: DashboardService = createMockFrontendService({
  initialSnapshot: dashboardMockSnapshot,
});
