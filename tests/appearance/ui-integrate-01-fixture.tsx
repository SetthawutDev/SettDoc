// Synthetic UI review only. This entry never loads real application services or credentials.
import { createRoot } from "react-dom/client";
import { useState } from "react";
import "../../code/apps/desktop/renderer/src/styles/theme.css";
import { Dashboard } from "../../code/apps/desktop/renderer/src/features/dashboard/Dashboard";
import { DashboardLoading } from "../../code/apps/desktop/renderer/src/features/dashboard/DashboardLoading";
import { dashboardMockSnapshot } from "../../code/apps/desktop/renderer/src/features/dashboard/dashboard.mock";
import { Settings } from "../../code/apps/desktop/renderer/src/features/settings/Settings";
import { SettingsLoading } from "../../code/apps/desktop/renderer/src/features/settings/SettingsLoading";
import { settingsMockSnapshot } from "../../code/apps/desktop/renderer/src/features/settings/settings.mock";
import { DetailedProgress } from "../../code/apps/desktop/renderer/src/features/detailed-progress/DetailedProgress";
import { detailedProgressMockSnapshot } from "../../code/apps/desktop/renderer/src/features/detailed-progress/detailed-progress.mock";
import { LoadingSurface } from "../../code/apps/desktop/renderer/src/components/LoadingSurface";
import { DocNestApp } from "../../code/apps/desktop/renderer/src/app/DocNestApp";

const noop = () => {};
function Fixture() {
  const [screen, setScreen] = useState("dashboard");
  (globalThis as any).uiIntegrationQa = { setScreen };
  if (screen === "dashboard-loading") return <DashboardLoading error={false} retry={noop} />;
  if (screen === "settings-loading") return <SettingsLoading error={false} retry={noop} onBack={noop} />;
  if (screen === "settings") return <Settings snapshot={settingsMockSnapshot} onBack={noop} onIntent={async () => true} />;
  if (screen === "progress") return <DetailedProgress snapshot={detailedProgressMockSnapshot} onClose={() => setScreen("dashboard")} onIntent={noop} />;
  if (screen === "shared-loading") return <LoadingSurface title="Project Details" error={false} retry={noop} onBack={noop} />;
  if (screen === "app") return <DocNestApp />;
  return <Dashboard snapshot={dashboardMockSnapshot} onIntent={async () => true} />;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
