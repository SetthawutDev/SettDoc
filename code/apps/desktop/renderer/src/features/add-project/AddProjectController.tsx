import { useFrontendSnapshot } from "../../services";
import { AddProject } from "./AddProject";
import type { AddProjectIntent, AddProjectService } from "./add-project.types";

export interface AddProjectControllerProps {
  service: AddProjectService;
  onCancel: () => void;
  onAdded: () => void;
  onOpenExistingProject: (projectKey: string) => void;
  onOpenSettings: () => void;
}

export function AddProjectController({
  onAdded,
  onCancel,
  onOpenExistingProject,
  onOpenSettings,
  service,
}: AddProjectControllerProps) {
  const snapshot = useFrontendSnapshot(service);

  if (!snapshot) {
    return null;
  }

  const handleIntent = async (intent: AddProjectIntent) => {
    await service.perform(intent);

    if (intent.type === "addProject") {
      onAdded();
    } else if (intent.type === "openExistingProject") {
      onOpenExistingProject(intent.projectKey);
    } else if (intent.type === "openSettings") {
      onOpenSettings();
    }
  };

  return (
    <AddProject
      snapshot={snapshot}
      onCancel={onCancel}
      onIntent={(intent) => void handleIntent(intent)}
    />
  );
}
