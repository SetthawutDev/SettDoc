import { useEffect } from "react";
import { useFrontendState, useInteraction, interactionKey, actionLabels, actionSuccess, actionFeedbackOptions, type Interaction } from "../../services";
import { syncFeedbackAttempt } from "../../services/sync-feedback";
import { LoadingSurface } from "../../components";
import { ProjectDetails } from "./ProjectDetails";
import type { ProjectDetailsService } from "./project-details.types";

export function ProjectDetailsController({
  onBack,
  service,
  onRemoveProject,
  onViewProgress,
  onOpenSettings,
  interaction,
}: {
  onBack: () => void;
  service: ProjectDetailsService;
  onRemoveProject?: (projectKey: string) => void;
  onViewProgress?: (projectKey: string) => void;
  onOpenSettings?: () => void;
  interaction?: Interaction;
}) {
  const { snapshot, error, retry, loading } = useFrontendState(service);
  const localActions = useInteraction();
  const actions = interaction ?? localActions;
  useEffect(() => {
    if (snapshot) actions.reconcileSync([snapshot]);
  }, [snapshot, actions.reconcileSync, actions.feedback]);

  if (!snapshot || loading) return <LoadingSurface title="Project Details" error={error} retry={retry} onBack={onBack} />;
  const prefix = `${snapshot.projectKey}/`;

  return (
    <ProjectDetails
      snapshot={snapshot}
      pending={new Set([...actions.pending].filter(key => key.startsWith(prefix)).map(key => key.slice(prefix.length)))}
      feedback={actions.feedbackOwner?.startsWith(prefix) ? actions.feedback : null}
      onBack={onBack}
      onOpenSettings={onOpenSettings}
      onIntent={(intent) => {
        if (intent.type === "viewProgress") {
          onViewProgress?.(snapshot.projectKey);
          return;
        }
        if (intent.type === "removeProject") {
          onRemoveProject?.(snapshot.projectKey);
          return;
        }
        const recovery = intent.type === "syncProject" || intent.type === "retryProject"
          ? syncFeedbackAttempt([snapshot], intent.type === "syncProject" ? intent.mode : snapshot.latestRun?.mode) : undefined;
        return actions.run(prefix + interactionKey(intent), actionLabels[intent.type] ?? "Action", () => service.perform(intent, run => recovery?.acceptedRuns?.push(run)), actionSuccess[intent.type], { ...actionFeedbackOptions(intent), recovery });
      }}
    />
  );
}
