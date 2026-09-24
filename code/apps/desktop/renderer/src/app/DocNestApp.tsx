import { useMemo, useState } from "react";
import { DashboardController, dashboardMockService } from "../features/dashboard";
import {
  createProjectDetailsMockService,
  ProjectDetailsController,
} from "../features/project-details";

export function DocNestApp() {
  const [selectedProjectKey, setSelectedProjectKey] = useState<string | null>(null);
  const projectService = useMemo(
    () =>
      selectedProjectKey ? createProjectDetailsMockService(selectedProjectKey) : null,
    [selectedProjectKey],
  );

  if (projectService) {
    return (
      <ProjectDetailsController
        service={projectService}
        onBack={() => setSelectedProjectKey(null)}
      />
    );
  }

  return (
    <DashboardController
      service={dashboardMockService}
      onOpenProject={setSelectedProjectKey}
    />
  );
}
