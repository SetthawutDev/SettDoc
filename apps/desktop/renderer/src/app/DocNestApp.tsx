/*
 * Purpose: Composes desktop navigation, global feedback, and feature controllers within the live renderer service context.
 * Used by:
 *   - apps/desktop/renderer/src/app/DocNestApp.conflicts.test.tsx
 *   - apps/desktop/renderer/src/app/DocNestApp.progress.test.tsx
 *   - apps/desktop/renderer/src/app/DocNestApp.removal.test.tsx
 *   - apps/desktop/renderer/src/app/DocNestApp.storage.test.tsx
 *   - apps/desktop/renderer/src/app/rel04-feedback.test.tsx
 *   - apps/desktop/renderer/src/app/ui-recovery.test.tsx
 *   - apps/desktop/renderer/src/features/add-project/add-project.test.tsx
 *   - apps/desktop/renderer/src/features/dashboard/dashboard-loading.test.tsx
 *   - apps/desktop/renderer/src/features/project-details/project-details.test.tsx
 *   - apps/desktop/renderer/src/features/settings/settings.test.tsx
 *   - apps/desktop/renderer/src/main.tsx
 *   - tests/appearance/ui-integrate-01-fixture.tsx
 *   - tests/appearance/ui-recovery-01-fixture.tsx
 */
import { LifecycleQuitOverlay } from "../features/quit-confirmation/quit-confirmation.live";
import { ChangeStorageController } from "../features/change-storage";
import { createChangeStorageLiveService } from "../features/change-storage/change-storage.live";
import { useEffect, useMemo, useRef, useState } from "react";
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
  type DashboardSnapshot,
  dashboardMockService,
} from "../features/dashboard";
import {
  createProjectDetailsLiveService,
  createProjectDetailsMockService,
  ProjectDetailsController,
  type ProjectDetailsSnapshot,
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
  | { type: "changeStorage" };

export function DocNestApp() {
  return <><DocNestContent />{window.docnest?.lifecycle ? <LifecycleQuitOverlay api={window.docnest.lifecycle} /> : null}</>;
}

// Service subscriptions and asynchronous updates belong to this component lifecycle, including
// navigation away from the current surface.
function DocNestContent() {
  const dashboardSnapshot = useRef<DashboardSnapshot | null>(null);
  const [initialDetails, setInitialDetails] = useState<ProjectDetailsSnapshot | null>(null);
  const [surface, setSurface] = useState<AppSurface>({ type: "dashboard" });
  const [dashboardRevision, setDashboardRevision] = useState(0);
  const [progressProjectKey, setProgressProjectKey] = useState<string | null>(null);
  const progressOpener = useRef<HTMLElement | null>(null);
  const openProgress = (projectKey: string) => {
    progressOpener.current = document.activeElement as HTMLElement | null;
    setProgressProjectKey(projectKey);
  };
  useEffect(() => {
    if (progressProjectKey === null && progressOpener.current) {
      if (progressOpener.current.isConnected) progressOpener.current.focus();
      progressOpener.current = null;
    }
  }, [progressProjectKey]);
  // Keep each existing interaction slot alive across navigation; navigation is not recovery evidence.
  const dashboardInteraction = useInteraction();
  const projectInteraction = useInteraction();
  const progressInteraction = useInteraction();
  const storageService = useMemo(() => window.docnest?.storageChange
    ? createChangeStorageLiveService(window.docnest.storageChange, () => setSurface({ type: "settings" }))
    : null, []);
  const progressService = useMemo(() => {
    if (progressProjectKey === null) return null;
    return window.docnest?.projectDetails && window.docnest.sync
      ? createDetailedProgressLiveService(progressProjectKey, window.docnest.projectDetails, window.docnest.sync)
      : detailedProgressMockService;
  }, [progressProjectKey]);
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
  const dashboardService = useMemo(() => {
    const service = window.docnest?.dashboard && window.docnest.sync
      ? createDashboardLiveService(window.docnest.dashboard, window.docnest.sync)
      : dashboardMockService;
    return { ...service,
      async getSnapshot() {
        const snapshot = await service.getSnapshot();
        dashboardSnapshot.current = snapshot;
        return snapshot;
      },
      subscribe(listener: Parameters<typeof service.subscribe>[0]) {
        return service.subscribe(event => { dashboardSnapshot.current = event.snapshot; listener(event); });
      },
    };
  }, []);

  useEffect(() => { void settingsService.getSnapshot().catch(() => {}); }, [settingsService]);

  const renderSurface = () => {
  if (projectService) {
    return (
      <>
      <ProjectDetailsController
        service={projectService}
        initialSnapshot={initialDetails?.projectKey === projectKey ? initialDetails : null}
        interaction={projectInteraction}
        onOpenSettings={() => setSurface({ type: "settings" })}
        onBack={() => setSurface({ type: "dashboard" })}
        onViewProgress={openProgress}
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

  return (
    <>
    <DashboardController
      key={dashboardRevision}
      service={dashboardService}
      interaction={dashboardInteraction}
      onAddProject={() => setSurface({ type: "addProject" })}
      onViewProgress={openProgress}
      onOpenProject={(projectKey) => {
        const project = dashboardSnapshot.current?.projects.find(value => value.key === projectKey);
        setInitialDetails(project ? { ...project, projectKey, notionRootUrl: "", tree: [] } : null);
        setSurface({ type: "project", projectKey });
      }}
      onOpenSettings={() => setSurface({ type: "settings" })}
    />
    {addProjectService ? <AddProjectController
      service={addProjectService}
      onAdded={() => {
        setDashboardRevision(value => value + 1);
        setSurface({ type: "dashboard" });
      }}
      onCancel={() => setSurface({ type: "dashboard" })}
      onOpenExistingProject={(projectKey) => setSurface({ type: "project", projectKey })}
      onOpenSettings={() => setSurface({ type: "settings" })}
    /> : null}
    </>
  );
  };
  return <>
    <div inert={progressProjectKey !== null} aria-hidden={progressProjectKey !== null || undefined}>{renderSurface()}</div>
    {progressService ? <DetailedProgressController service={progressService} interaction={progressInteraction}
      onOpenSettings={() => { setProgressProjectKey(null); setSurface({ type: "settings" }); }}
      onClose={() => setProgressProjectKey(null)} /> : null}
  </>;

}
