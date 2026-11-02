import { LifecycleQuitOverlay } from "../features/quit-confirmation/quit-confirmation.live";
import { ChangeStorageController } from "../features/change-storage";
import { createChangeStorageLiveService } from "../features/change-storage/change-storage.live";
import { useMemo, useState } from "react";
import { useInteraction } from "../services/useInteraction";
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

import {
  createDetailedProgressLiveService,
  DetailedProgressController,
  detailedProgressMockService,
} from "../features/detailed-progress";


type AppSurface =
  | { type: "dashboard" }
  | { type: "addProject" }
  | { type: "project"; projectKey: string }
  | { type: "removeProject"; projectKey: string }
  | { type: "settings" }
  | { type: "changeStorage" }
  | { type: "progress"; projectKey: string; origin: "dashboard" | "project" };

export function DocNestApp() {
  return <><DocNestContent />{window.docnest?.lifecycle ? <LifecycleQuitOverlay api={window.docnest.lifecycle} /> : null}</>;
}

function DocNestContent() {
  const [surface, setSurface] = useState<AppSurface>({ type: "dashboard" });
  // Keep each existing interaction slot alive across navigation; navigation is not recovery evidence.
  const dashboardInteraction = useInteraction();
  const projectInteraction = useInteraction();
  const progressInteraction = useInteraction();
  const storageService = useMemo(() => window.docnest?.storageChange
    ? createChangeStorageLiveService(window.docnest.storageChange, () => setSurface({ type: "settings" }))
    : null, []);
  const progressService = useMemo(() => {
    if (surface.type !== "progress") return null;
    return window.docnest?.projectDetails && window.docnest.sync
      ? createDetailedProgressLiveService(surface.projectKey, window.docnest.projectDetails, window.docnest.sync)
      : detailedProgressMockService;
  }, [surface]);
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
    [surface.type],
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


  if (surface.type === "progress" && progressService) {
    return <DetailedProgressController service={progressService} interaction={progressInteraction} onOpenSettings={() => setSurface({ type: "settings" })} onClose={() =>
      setSurface(surface.origin === "project"
        ? { type: "project", projectKey: surface.projectKey }
        : { type: "dashboard" })} />;
  }

  if (projectService) {
    return (
      <>
      <ProjectDetailsController
        service={projectService}
        interaction={projectInteraction}
        onOpenSettings={() => setSurface({ type: "settings" })}
        onBack={() => setSurface({ type: "dashboard" })}
        onViewProgress={(projectKey) => setSurface({ type: "progress", projectKey, origin: "project" })}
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

  if (surface.type === "changeStorage" && storageService) {
    return <ChangeStorageController service={storageService} onCancel={async () => {
      await window.docnest!.storageChange!.perform({ type: "cancel" });
      setSurface({ type: "settings" });
    }} />;
  }

  if (surface.type === "settings") {
    return (
      <SettingsController
        service={settingsService}
        onStorageSelected={async () => {
          if (await window.docnest?.storageChange?.getSnapshot()) setSurface({ type: "changeStorage" });
        }}
        onBack={() => setSurface({ type: "dashboard" })}
      />
    );
  }

  if (addProjectService) {
    return (
      <>
        <DashboardController service={dashboardService}
          interaction={dashboardInteraction}
          onViewProgress={(projectKey) => setSurface({ type: "progress", projectKey, origin: "dashboard" })} />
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
      interaction={dashboardInteraction}
      onAddProject={() => setSurface({ type: "addProject" })}
      onViewProgress={(projectKey) => setSurface({ type: "progress", projectKey, origin: "dashboard" })}
      onOpenProject={(projectKey) => setSurface({ type: "project", projectKey })}
      onOpenSettings={() => setSurface({ type: "settings" })}
    />
  );
}
