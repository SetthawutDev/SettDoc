/*
 * Purpose: Supports ui integrate 01 fixture verification using synthetic inputs and explicit test boundaries.
 * Used by:
 *   - tests/appearance/ui-integrate-01.cjs
 */
// Synthetic UI review only. This entry never loads real application services or credentials.
import { createRoot } from "react-dom/client";
import { useState } from "react";
import "../../apps/desktop/renderer/src/styles/theme.css";
import { Dashboard } from "../../apps/desktop/renderer/src/features/dashboard/Dashboard";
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
  if (screen === "dashboard-loading") return <DashboardLoading error={false} retry={noop} />;
  if (screen === "settings-loading") return <Settings snapshot={null} onBack={noop} onIntent={noop} />;
  if (screen === "settings") return <Settings snapshot={settingsMockSnapshot} onBack={noop} onIntent={async () => true} />;
  if (screen === "progress") return <DetailedProgress snapshot={detailedProgressMockSnapshot} onClose={() => setScreen("dashboard")} onIntent={noop} />;
  if (screen === "shared-loading") return <LoadingSurface title="Project Details" error={false} retry={noop} onBack={noop} />;
  if (screen === "app") return <DocNestApp />;
  return <Dashboard snapshot={dashboardMockSnapshot} onIntent={async () => true} />;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
