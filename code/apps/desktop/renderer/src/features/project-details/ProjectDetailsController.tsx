import { useFrontendState, useInteraction, interactionKey, actionLabels, actionSuccess } from "../../services";
import { LoadFeedback } from "../../components";
import { ProjectDetails } from "./ProjectDetails";
import type { ProjectDetailsService } from "./project-details.types";

export function ProjectDetailsController({
  onBack,
  service,
  onRemoveProject,
  onViewProgress,
  onReviewConflict,
}: {
  onBack: () => void;
  service: ProjectDetailsService;
  onRemoveProject?: (projectKey: string) => void;
  onViewProgress?: (projectKey: string) => void;
  onReviewConflict?: (projectKey: string) => void;
}) {
  const { snapshot, error, retry } = useFrontendState(service);
  const actions = useInteraction();

  if (!snapshot) return <LoadFeedback error={error} retry={retry} label="project" />;

  return (
    <ProjectDetails
      snapshot={snapshot}
      pending={actions.pending}
      feedback={actions.feedback}
      onBack={onBack}
      onIntent={(intent) => {
        if (intent.type === "reviewConflict") {
          onReviewConflict?.(snapshot.projectKey);
          return;
        }
        if (intent.type === "viewProgress") {
          onViewProgress?.(snapshot.projectKey);
          return;
        }
        if (intent.type === "removeProject") {
          onRemoveProject?.(snapshot.projectKey);
          return;
        }
        void actions.run(interactionKey(intent), actionLabels[intent.type] ?? "Action", () => service.perform(intent), actionSuccess[intent.type]);
      }}
    />
  );
}
