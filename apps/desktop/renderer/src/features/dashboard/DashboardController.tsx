/*
 * Purpose: Owns dashboard interaction state and connects service updates to presentation.
 * Used by:
 *   - apps/desktop/renderer/src/app/interaction-hardening.test.tsx
 *   - apps/desktop/renderer/src/app/rel04-feedback.test.tsx
 *   - apps/desktop/renderer/src/app/routine-feedback.test.tsx
 *   - apps/desktop/renderer/src/components/rel03-recovery.test.tsx
 *   - apps/desktop/renderer/src/features/dashboard/dashboard-loading.test.tsx
 *   - apps/desktop/renderer/src/features/dashboard/dashboard.test.tsx
 *   - apps/desktop/renderer/src/features/dashboard/index.ts
 *   - apps/desktop/renderer/src/features/dashboard/project-card-feedback.test.tsx
 */
import { useEffect, useState } from "react";
import { useFrontendState, useInteraction, interactionKey, actionLabels, actionSuccess, actionFeedbackOptions, type Interaction } from "../../services";
import { syncFeedbackAttempt } from "../../services/sync-feedback";
import { canManuallySyncProject } from "./manual-sync";
import { DashboardLoading } from "./DashboardLoading";
import { Dashboard } from "./Dashboard";
import type { DashboardService } from "./dashboard.types";

// Service subscriptions and asynchronous updates belong to this component lifecycle, including
// navigation away from the current surface.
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
  const [attempt, setAttempt] = useState(0);
  const [ready, setReady] = useState<{ service: DashboardService; attempt: number } | null>(null);
  // Only Dashboard holds its skeleton for a minimum duration; data may take longer.
  useEffect(() => {
    const timer = setTimeout(() => setReady({ service, attempt }), 450);
    return () => clearTimeout(timer);
  }, [service, attempt]);
  const retryLoading = () => {
    setAttempt(value => value + 1);
    retry();
  };
  const minimumElapsed = ready?.service === service && ready.attempt === attempt;
  const localActions = useInteraction();
  const actions = interaction ?? localActions;
  useEffect(() => {
    if (snapshot) actions.reconcileSync(snapshot.projects.map(project => ({ ...project, projectKey: project.key })));
  }, [snapshot, actions.reconcileSync, actions.feedback]);

  if (!snapshot || loading || !minimumElapsed) return <DashboardLoading error={error} retry={retryLoading} />;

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
