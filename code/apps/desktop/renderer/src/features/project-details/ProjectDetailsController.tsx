import { useFrontendSnapshot } from "../../services";
import { ProjectDetails } from "./ProjectDetails";
import type { ProjectDetailsService } from "./project-details.types";

export function ProjectDetailsController({
  onBack,
  service,
}: {
  onBack: () => void;
  service: ProjectDetailsService;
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
      onIntent={(intent) => void service.perform(intent)}
    />
  );
}
