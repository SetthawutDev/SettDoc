import { useMemo, useState } from "react";
import { createRemoveProjectLiveService, RemoveProjectController } from "../features/remove-project";
import {
  AddProjectController,
  createAddProjectLiveService,
  createAddProjectMockService,
} from "../features/add-project";
import {
  createDashboardLiveService,
  DashboardController,
  dashboardMockService,
} from "../features/dashboard";
import {
  createProjectDetailsLiveService,
  createProjectDetailsMockService,
  ProjectDetailsController,
} from "../features/project-details";
import {
  createSettingsLiveService,
  SettingsController,
  settingsMockService,
} from "../features/settings";

type AppSurface =
  | { type: "dashboard" }
  | { type: "addProject" }
  | { type: "project"; projectKey: string }
  | { type: "removeProject"; projectKey: string }
  | { type: "settings" };

export function DocNestApp() {
  const [surface, setSurface] = useState<AppSurface>({ type: "dashboard" });
  const projectKey = surface.type === "project" || surface.type === "removeProject" ? surface.projectKey : null;
  const removeProjectService = useMemo(() => {
    if (surface.type !== "removeProject" || !window.docnest?.projectDetails) return null;
    return createRemoveProjectLiveService(surface.projectKey, window.docnest.projectDetails);
  }, [surface]);
  const projectService = useMemo(
    () => {
      if (projectKey === null) return null;

      return typeof window !== "undefined"
        && window.docnest?.projectDetails
        && window.docnest.sync
        ? createProjectDetailsLiveService(
            projectKey,
            window.docnest.projectDetails,
            window.docnest.sync,
          )
        : createProjectDetailsMockService(projectKey);
    },
    [projectKey],
  );
  const addProjectService = useMemo(
    () => {
      if (surface.type !== "addProject") return null;

      return typeof window !== "undefined" && window.docnest?.addProject
        ? createAddProjectLiveService(window.docnest.addProject)
        : createAddProjectMockService();
    },
    [surface],
  );
  const settingsService = useMemo(
    () => (
      typeof window !== "undefined" && window.docnest?.settings
        ? createSettingsLiveService(window.docnest.settings)
        : settingsMockService
    ),
    [],
  );
  const dashboardService = useMemo(
    () =>
      typeof window !== "undefined"
        && window.docnest?.dashboard
        && window.docnest.sync
        ? createDashboardLiveService(
            window.docnest.dashboard,
            window.docnest.sync,
          )
        : dashboardMockService,
    [],
  );

  if (projectService) {
    return (
      <>
      <ProjectDetailsController
        service={projectService}
        onBack={() => setSurface({ type: "dashboard" })}
        onRemoveProject={(projectKey) => setSurface({ type: "removeProject", projectKey })}
      />
      {removeProjectService && projectKey ? (
        <RemoveProjectController service={removeProjectService}
          onCancel={() => setSurface({ type: "project", projectKey })}
          onRemoved={() => setSurface({ type: "dashboard" })} />
      ) : null}
      </>
    );
  }

  if (surface.type === "settings") {
    return (
      <SettingsController
        service={settingsService}
        onBack={() => setSurface({ type: "dashboard" })}
      />
    );
  }

  if (addProjectService) {
    return (
      <>
        <DashboardController service={dashboardService} />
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
      service={dashboardService}
      onAddProject={() => setSurface({ type: "addProject" })}
      onOpenProject={(projectKey) => setSurface({ type: "project", projectKey })}
      onOpenSettings={() => setSurface({ type: "settings" })}
    />
  );
}
