import { useFrontendState, useInteraction, interactionKey, actionLabels, actionSuccess } from "../../services";
import { LoadFeedback } from "../../components";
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
  const { snapshot, error, retry } = useFrontendState(service);
  const actions = useInteraction();

  if (!snapshot) return <LoadFeedback error={error} retry={retry} label="Dashboard" />;

  const handleIntent = async (intent: Parameters<typeof service.perform>[0]) => {
    if (intent.type === "reviewConflict") {
      onReviewConflict?.(intent.projectKey);
      return;
    }
    if (intent.type === "viewProgress") {
      onViewProgress?.(intent.projectKey);
      return;
    }
    await actions.run(interactionKey(intent), actionLabels[intent.type] ?? "Action", async () => {
      await service.perform(intent);
    }, actionSuccess[intent.type]);
    if (intent.type === "addProject") {
      onAddProject?.();
    } else if (intent.type === "openProject") {
      onOpenProject?.(intent.projectKey);
    } else if (intent.type === "openSettings") {
      onOpenSettings?.();
    }
  };

  return (
    <Dashboard snapshot={snapshot} pending={actions.pending} feedback={actions.feedback}
      onIntent={(intent) => void handleIntent(intent)} />
  );
}
