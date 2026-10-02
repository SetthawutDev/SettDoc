import { useMemo, useState } from "react";
import {
  AddProjectController,
  createAddProjectMockService,
} from "../features/add-project";
import { DashboardController, dashboardMockService } from "../features/dashboard";
import {
  createProjectDetailsMockService,
  ProjectDetailsController,
} from "../features/project-details";
import { SettingsController, settingsMockService } from "../features/settings";

type AppSurface =
  | { type: "dashboard" }
  | { type: "addProject" }
  | { type: "project"; projectKey: string }
  | { type: "settings" };

export function DocNestApp() {
  const [surface, setSurface] = useState<AppSurface>({ type: "dashboard" });
  const projectService = useMemo(
    () =>
      surface.type === "project" ? createProjectDetailsMockService(surface.projectKey) : null,
    [surface],
  );
  const addProjectService = useMemo(
    () => (surface.type === "addProject" ? createAddProjectMockService() : null),
    [surface],
  );

  if (projectService) {
    return (
      <ProjectDetailsController
        service={projectService}
        onBack={() => setSurface({ type: "dashboard" })}
      />
    );
  }

  if (surface.type === "settings") {
    return (
      <SettingsController
        service={settingsMockService}
        onBack={() => setSurface({ type: "dashboard" })}
      />
    );
  }

  if (addProjectService) {
    return (
      <>
        <DashboardController service={dashboardMockService} />
        <AddProjectController
          service={addProjectService}
          onAdded={() => setSurface({ type: "dashboard" })}
          onCancel={() => setSurface({ type: "dashboard" })}
          onOpenExistingProject={(projectKey) =>
            setSurface({ type: "project", projectKey })
          }
          onOpenSettings={() => setSurface({ type: "settings" })}
        />
      </>
    );
  }

  return (
    <DashboardController
      service={dashboardMockService}
      onAddProject={() => setSurface({ type: "addProject" })}
      onOpenProject={(projectKey) => setSurface({ type: "project", projectKey })}
      onOpenSettings={() => setSurface({ type: "settings" })}
    />
  );
}
