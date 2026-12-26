/*
 * Purpose: Supports ui recovery 01 fixture verification using synthetic inputs and explicit test boundaries.
 * Used by:
 *   - tests/appearance/ui-recovery-01.cjs
 */
// Synthetic UI review only. This entry never loads real application services or credentials.
import { createRoot } from "react-dom/client";
import { useState } from "react";
import "../../apps/desktop/renderer/src/styles/theme.css";
import { Dashboard } from "../../apps/desktop/renderer/src/features/dashboard/Dashboard";
import { ProjectDetails } from "../../apps/desktop/renderer/src/features/project-details/ProjectDetails";
import { projectDetailsMockSnapshot } from "../../apps/desktop/renderer/src/features/project-details/project-details.mock";
import { DashboardLoading } from "../../apps/desktop/renderer/src/features/dashboard/DashboardLoading";
import { dashboardMockSnapshot } from "../../apps/desktop/renderer/src/features/dashboard/dashboard.mock";
import { Settings } from "../../apps/desktop/renderer/src/features/settings/Settings";
import { settingsMockSnapshot } from "../../apps/desktop/renderer/src/features/settings/settings.mock";
import { DetailedProgress } from "../../apps/desktop/renderer/src/features/detailed-progress/DetailedProgress";
import { detailedProgressMockSnapshot } from "../../apps/desktop/renderer/src/features/detailed-progress/detailed-progress.mock";
import { LoadingSurface } from "../../apps/desktop/renderer/src/components/LoadingSurface";
import { DocNestApp } from "../../apps/desktop/renderer/src/app/DocNestApp";

const noop = () => {};
function Fixture() {
  const [screen, setScreen] = useState("dashboard");
  (globalThis as any).uiIntegrationQa = { setScreen };
  if (["dashboard-paused", "dashboard-project-paused", "dashboard-both-paused"].includes(screen)) {
    const global = screen !== "dashboard-project-paused", paused = screen !== "dashboard-paused";
    return <Dashboard snapshot={{ ...dashboardMockSnapshot, background: global ? "paused" : "running", projects: dashboardMockSnapshot.projects.map(project => ({ ...project,
      activity: "idle", title: project.title + " — Synthetic documentation and synchronization project", projectPaused: paused, condition: global ? "pausedGlobally" : "pausedProject" })) }} onIntent={noop} />;
  }
  if (screen === "dashboard-active-history" || screen === "details-active-history") {
    const state = { activity: "syncing" as const, activeMode: "incremental" as const, condition: "normal" as const,
      latestRun: { outcome: "failed" as const, when: "Yesterday", mode: "full" as const, counts: { successful: 0, skipped: 0, failed: 1 }, issues: [{ kind: "unknown" as const, code: "network_failure" }] },
      maintenance: { status: "pending" as const, issues: [{ kind: "cleanup" as const, scope: "maintenance" as const }] } };
    return screen === "dashboard-active-history" ? <Dashboard snapshot={{ ...dashboardMockSnapshot, projects: dashboardMockSnapshot.projects.map(project => ({ ...project, ...state })) }} onIntent={noop} />
      : <ProjectDetails snapshot={{ ...projectDetailsMockSnapshot, ...state }} onBack={noop} onIntent={noop} />;
  }
  if (screen === "dashboard-loading") return <DashboardLoading error={false} retry={noop} />;
  if (screen === "settings-loading") return <Settings snapshot={null} onBack={noop} onIntent={noop} />;
  if (screen === "settings") return <Settings snapshot={settingsMockSnapshot} onBack={noop} onIntent={async () => true} />;
  if (screen === "progress") return <DetailedProgress snapshot={detailedProgressMockSnapshot} onClose={() => setScreen("dashboard")} onIntent={noop} />;
  if (screen === "shared-loading") return <LoadingSurface title="Project Details" error={false} retry={noop} onBack={noop} />;
  if (screen === "app") return <DocNestApp />;
  return <Dashboard snapshot={dashboardMockSnapshot} onIntent={async () => true} />;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
