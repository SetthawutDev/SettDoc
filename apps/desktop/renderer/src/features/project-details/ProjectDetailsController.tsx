/*
 * Purpose: Owns project details interaction state and connects service updates to presentation.
 * Used by:
 *   - apps/desktop/renderer/src/app/interaction-hardening.test.tsx
 *   - apps/desktop/renderer/src/app/navigation-loading.test.tsx
 *   - apps/desktop/renderer/src/app/rel04-feedback.test.tsx
 *   - apps/desktop/renderer/src/app/ui-recovery.test.tsx
 *   - apps/desktop/renderer/src/components/LoadingSurface.test.tsx
 *   - apps/desktop/renderer/src/components/rel03-recovery.test.tsx
 *   - apps/desktop/renderer/src/features/project-details/index.ts
 *   - apps/desktop/renderer/src/features/project-details/project-details.test.tsx
 */
import { useEffect } from "react";
import { useFrontendState, useInteraction, interactionKey, actionLabels, actionSuccess, actionFeedbackOptions, type Interaction } from "../../services";
import { syncFeedbackAttempt } from "../../services/sync-feedback";
import { Button, LoadFeedback, MainWindowShell } from "../../components";
import { ProjectDetails } from "./ProjectDetails";
import type { ProjectDetailsSnapshot, ProjectDetailsService } from "./project-details.types";

// Service subscriptions and asynchronous updates belong to this component lifecycle, including
// navigation away from the current surface.
export function ProjectDetailsController({
  onBack,
  service,
  onRemoveProject,
  onViewProgress,
  onOpenSettings,
  interaction,
  initialSnapshot = null,
}: {
  onBack: () => void;
  service: ProjectDetailsService;
  initialSnapshot?: ProjectDetailsSnapshot | null;
  onRemoveProject?: (projectKey: string) => void;
  onViewProgress?: (projectKey: string) => void;
  onOpenSettings?: () => void;
  interaction?: Interaction;
}) {
  const { snapshot, error, retry, loading } = useFrontendState(service, initialSnapshot);
  const localActions = useInteraction();
  const actions = interaction ?? localActions;
  useEffect(() => {
    if (snapshot) actions.reconcileSync([snapshot]);
  }, [snapshot, actions.reconcileSync, actions.feedback]);

  if (!snapshot || loading) return <MainWindowShell className="dn-project-details-shell" surface="Project Details"
    navigation={<Button size="compact" variant="utility" onClick={onBack}>← Back</Button>}>
    <main className="dn-project-details-content" aria-busy={!error}>
      <LoadFeedback label="Project Details" error={error} retry={retry} />
    </main>
  </MainWindowShell>;
  const prefix = `${snapshot.projectKey}/`;

  return (
    <ProjectDetails
      snapshot={snapshot}
      loadingDetails={snapshot === initialSnapshot}
      loadError={error}
      onRetry={retry}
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
