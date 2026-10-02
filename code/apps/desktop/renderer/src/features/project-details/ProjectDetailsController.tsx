import { useFrontendSnapshot } from "../../services";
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
  const snapshot = useFrontendSnapshot(service);

  if (!snapshot) {
    return (
      <div className="dn-project-details-loading" data-theme="dark" role="status">
        Loading project…
      </div>
    );
  }

  return (
    <ProjectDetails
      snapshot={snapshot}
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
        void service.perform(intent);
      }}
    />
  );
}
