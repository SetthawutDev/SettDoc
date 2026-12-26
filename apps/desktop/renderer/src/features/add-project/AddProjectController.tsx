/*
 * Purpose: Owns add project interaction state and connects service updates to presentation.
 * Used by:
 *   - apps/desktop/renderer/src/app/interaction-hardening.test.tsx
 *   - apps/desktop/renderer/src/components/LoadingSurface.test.tsx
 *   - apps/desktop/renderer/src/features/add-project/add-project.test.tsx
 *   - apps/desktop/renderer/src/features/add-project/index.ts
 */
import { useRef, useState } from "react";
import { useFrontendState, useInteraction, actionLabels } from "../../services";
import { LoadingSurface } from "../../components";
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
  const { snapshot, error, retry, loading } = useFrontendState(service);
  const actions = useInteraction();

  if (!snapshot || loading) {
    return <LoadingSurface title="Add Project" error={error} retry={retry} dialog onDismiss={onCancel} />;
  }

  const handleIntent = async (intent: AddProjectIntent) => {
    if (pending.current) return;
    pending.current = true;
    if (intent.type === "addProject") setRegistering(true);
    try {
      await actions.run("addProject", intent.type === "addProject" ? "Add project" : intent.type === "chooseDestination" ? "Choose folder" : actionLabels[intent.type] ?? "Validate project", async () => {
        await service.perform(intent);

        if (intent.type === "addProject") {
          const result = await service.getSnapshot();
          if (result.phase === "default" && result.notionRootUrl === "" && !result.failure) onAdded();
        } else if (intent.type === "openExistingProject") {
          onOpenExistingProject(intent.projectKey);
        } else if (intent.type === "openSettings") {
          onOpenSettings();
        }
      });
    } finally { pending.current = false; setRegistering(false); }
  };

  return (
    <AddProject
      snapshot={snapshot}
      registering={registering}
      pending={actions.pending.size > 0}
      feedback={actions.feedback}
      onCancel={onCancel}
      onIntent={(intent) => void handleIntent(intent)}
    />
  );
}
