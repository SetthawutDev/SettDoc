import { useMemo, useState } from "react";
import { DashboardController, dashboardMockService } from "../features/dashboard";
import {
  createProjectDetailsMockService,
  ProjectDetailsController,
} from "../features/project-details";
import { SettingsController, settingsMockService } from "../features/settings";

type AppSurface =
  | { type: "dashboard" }
  | { type: "project"; projectKey: string }
  | { type: "settings" };

export function DocNestApp() {
  const [surface, setSurface] = useState<AppSurface>({ type: "dashboard" });
  const projectService = useMemo(
    () =>
      surface.type === "project" ? createProjectDetailsMockService(surface.projectKey) : null,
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

  return (
    <DashboardController
      service={dashboardMockService}
      onOpenProject={(projectKey) => setSurface({ type: "project", projectKey })}
      onOpenSettings={() => setSurface({ type: "settings" })}
    />
  );
}
