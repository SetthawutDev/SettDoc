import { useFrontendSnapshot } from "../../services";
import { Dashboard } from "./Dashboard";
import type { DashboardService } from "./dashboard.types";

export function DashboardController({
  onAddProject,
  onOpenProject,
  onOpenSettings,
  onViewProgress,
  onReviewConflict,
  service,
}: {
  service: DashboardService;
  onAddProject?: () => void;
  onOpenProject?: (projectKey: string) => void;
  onOpenSettings?: () => void;
  onViewProgress?: (projectKey: string) => void;
  onReviewConflict?: (projectKey: string) => void;
}) {
  const snapshot = useFrontendSnapshot(service);

  if (!snapshot) {
    return (
      <div className="dn-dashboard-loading" data-theme="dark" role="status">
        Loading Dashboard…
      </div>
    );
  }

  const handleIntent = async (intent: Parameters<typeof service.perform>[0]) => {
    if (intent.type === "reviewConflict") {
      onReviewConflict?.(intent.projectKey);
      return;
    }
    if (intent.type === "viewProgress") {
      onViewProgress?.(intent.projectKey);
      return;
    }
    await service.perform(intent);
    if (intent.type === "addProject") {
      onAddProject?.();
    } else if (intent.type === "openProject") {
      onOpenProject?.(intent.projectKey);
    } else if (intent.type === "openSettings") {
      onOpenSettings?.();
    }
  };

  return <Dashboard snapshot={snapshot} onIntent={(intent) => void handleIntent(intent)} />;
}
