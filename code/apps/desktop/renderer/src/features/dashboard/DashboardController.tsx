import { useEffect } from "react";
import { useFrontendState, useInteraction, interactionKey, actionLabels, actionSuccess, actionFeedbackOptions, type Interaction } from "../../services";
import { syncFeedbackAttempt } from "../../services/sync-feedback";
import { canManuallySyncProject } from "./manual-sync";
import { DashboardLoading } from "./DashboardLoading";
import { Dashboard } from "./Dashboard";
import type { DashboardService } from "./dashboard.types";

export function DashboardController({
  onAddProject,
  onOpenProject,
  onOpenSettings,
  onViewProgress,
  service,
  interaction,
}: {
  service: DashboardService;
  interaction?: Interaction;
  onAddProject?: () => void;
  onOpenProject?: (projectKey: string) => void;
  onOpenSettings?: () => void;
  onViewProgress?: (projectKey: string) => void;
}) {
  const { snapshot, error, retry, loading } = useFrontendState(service);
  const localActions = useInteraction();
  const actions = interaction ?? localActions;
  useEffect(() => {
    if (snapshot) actions.reconcileSync(snapshot.projects.map(project => ({ ...project, projectKey: project.key })));
  }, [snapshot, actions.reconcileSync, actions.feedback]);

  if (!snapshot || loading) return <DashboardLoading error={error} retry={retry} />;

  const handleIntent = async (intent: Parameters<typeof service.perform>[0]) => {
    if (intent.type === "viewProgress") {
      onViewProgress?.(intent.projectKey);
      return;
    }
    const project = "projectKey" in intent ? snapshot.projects.find(value => value.key === intent.projectKey) : undefined;
    const recovery = intent.type === "syncAll"
      ? syncFeedbackAttempt(snapshot.projects.filter(canManuallySyncProject).map(value => ({ ...value, projectKey: value.key })))
      : (intent.type === "syncProject" || intent.type === "retryProject") && project
        ? syncFeedbackAttempt([{ ...project, projectKey: project.key }], intent.type === "syncProject" ? intent.mode : project.latestRun?.mode) : undefined;
    const completed = await actions.run(interactionKey(intent), actionLabels[intent.type] ?? "Action", async () => {
      await service.perform(intent, run => recovery?.acceptedRuns?.push(run));
    }, actionSuccess[intent.type], { ...actionFeedbackOptions(intent), recovery });
    if (!completed) return false;
    if (intent.type === "addProject") {
      onAddProject?.();
    } else if (intent.type === "openProject") {
      onOpenProject?.(intent.projectKey);
    } else if (intent.type === "openSettings") {
      onOpenSettings?.();
    }
    return completed;
  };

  return (
    <Dashboard snapshot={snapshot} pending={actions.pending} feedback={actions.feedback}
      onIntent={handleIntent} />
  );
}
