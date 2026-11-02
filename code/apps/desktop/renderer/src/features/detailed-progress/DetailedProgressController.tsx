import { useEffect } from "react";
import { useFrontendState, useInteraction, type Interaction } from "../../services";
import { syncFeedbackAttempt } from "../../services/sync-feedback";
import { LoadFeedback } from "../../components";
import { DetailedProgress } from "./DetailedProgress";
import type { DetailedProgressService } from "./detailed-progress.types";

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
  const { snapshot, error, retry } = useFrontendState(service);
  const localActions = useInteraction();
  const actions = interaction ?? localActions;
  useEffect(() => {
    if (snapshot?.projectKey) actions.reconcileSync([{ ...snapshot, projectKey: snapshot.projectKey }]);
  }, [snapshot, actions.reconcileSync, actions.feedback]);

  if (!snapshot) return <LoadFeedback error={error} retry={retry} label="Progress" />;
  const prefix = `${snapshot.projectKey ?? "progress"}/`;

  return (
    <DetailedProgress
      snapshot={snapshot}
      pending={actions.pending.has(prefix + "cancelRun") || actions.pending.has(prefix + "resumeProject") || (snapshot.activity === "idle" && actions.pending.has(prefix + "retryRun"))}
      feedback={actions.feedbackOwner?.startsWith(prefix) ? actions.feedback : null}
      onClose={onClose}
      onOpenSettings={onOpenSettings}
      onIntent={(intent) => {
        const recovery = intent.type === "retryRun" && snapshot.projectKey
          ? syncFeedbackAttempt([{ ...snapshot, projectKey: snapshot.projectKey }], snapshot.latestRun?.mode) : undefined;
        void actions.run(prefix + intent.type, "Progress", () => service.perform(intent, run => recovery?.acceptedRuns?.push(run)), undefined, { announcePendingOnly: true, recovery });
      }}
    />
  );
}
