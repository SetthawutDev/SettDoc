import { useRef, useState } from "react";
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
  const pending = useRef(false);
  const [registering, setRegistering] = useState(false);
  const snapshot = useFrontendSnapshot(service);

  if (!snapshot) {
    return null;
  }

  const handleIntent = async (intent: AddProjectIntent) => {
    if (pending.current) return;
    pending.current = true;
    if (intent.type === "addProject") setRegistering(true);
    try {
      await service.perform(intent);

      if (intent.type === "addProject") {
        const result = await service.getSnapshot();
        if (result.phase === "default" && result.notionRootUrl === "" && !result.failure) onAdded();
      } else if (intent.type === "openExistingProject") {
        onOpenExistingProject(intent.projectKey);
      } else if (intent.type === "openSettings") {
        onOpenSettings();
      }
    } finally { pending.current = false; setRegistering(false); }
  };

  return (
    <AddProject
      snapshot={snapshot}
      registering={registering}
      onCancel={onCancel}
      onIntent={(intent) => void handleIntent(intent)}
    />
  );
}
