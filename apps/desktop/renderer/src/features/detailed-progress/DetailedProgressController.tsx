/*
 * Purpose: Owns detailed progress interaction state and connects service updates to presentation.
 * Used by:
 *   - apps/desktop/renderer/src/app/rel04-feedback.test.tsx
 *   - apps/desktop/renderer/src/app/routine-feedback.test.tsx
 *   - apps/desktop/renderer/src/components/LoadingSurface.test.tsx
 *   - apps/desktop/renderer/src/components/rel03-recovery.test.tsx
 *   - apps/desktop/renderer/src/features/detailed-progress/detailed-progress.test.tsx
 *   - apps/desktop/renderer/src/features/detailed-progress/index.ts
 */
import { useEffect } from "react";
import { useFrontendState, useInteraction, type Interaction } from "../../services";
import { syncFeedbackAttempt } from "../../services/sync-feedback";
import { DetailedProgress } from "./DetailedProgress";
import type { DetailedProgressService } from "./detailed-progress.types";

// Service subscriptions and asynchronous updates belong to this component lifecycle, including
// navigation away from the current surface.
export function DetailedProgressController({
  onClose,
  service,
  onOpenSettings,
  interaction,
}: {
  onClose: () => void;
  service: DetailedProgressService;
  onOpenSettings?: () => void;
  interaction?: Interaction;
}) {
  const { snapshot, error, retry, loading } = useFrontendState(service);
  const localActions = useInteraction();
  const actions = interaction ?? localActions;
  useEffect(() => {
    if (snapshot?.projectKey) actions.reconcileSync([{ ...snapshot, projectKey: snapshot.projectKey }]);
  }, [snapshot, actions.reconcileSync, actions.feedback]);

  const prefix = `${snapshot?.projectKey ?? "progress"}/`;

  return (
    <DetailedProgress
      snapshot={loading ? undefined : snapshot ?? undefined}
      loadingError={error}
      onRetry={retry}
      pending={actions.pending.has(prefix + "cancelRun") || actions.pending.has(prefix + "resumeProject") || (snapshot?.activity === "idle" && actions.pending.has(prefix + "retryRun"))}
      feedback={actions.feedbackOwner?.startsWith(prefix) ? actions.feedback : null}
      onClose={onClose}
      onOpenSettings={onOpenSettings}
      onIntent={(intent) => {
        if (!snapshot) return;
        const recovery = intent.type === "retryRun" && snapshot.projectKey
          ? syncFeedbackAttempt([{ ...snapshot, projectKey: snapshot.projectKey }], snapshot.latestRun?.mode) : undefined;
        void actions.run(prefix + intent.type, "Progress", () => service.perform(intent, run => recovery?.acceptedRuns?.push(run)), undefined, { announcePendingOnly: true, recovery });
      }}
    />
  );
}
