/*
 * Purpose: Provides synthetic add project state for previews and tests without accessing credentials or private documents.
 * Used by:
 *   - apps/desktop/renderer/src/components/page-reveal.test.tsx
 *   - apps/desktop/renderer/src/features/add-project/add-project.test.tsx
 *   - apps/desktop/renderer/src/features/add-project/index.ts
 *   - tests/appearance/fixtures.tsx
 */
import {
  createMockFrontendService,
  type MockFrontendService,
} from "../../mocks";
import type {
  AddProjectEvent,
  AddProjectIntent,
  AddProjectSnapshot,
} from "./add-project.types";

export const addProjectMockSnapshot: AddProjectSnapshot = {
  phase: "default",
  notionRootUrl: "",
  connection: "connected",
  destination: {
    status: "available",
    path: "~/Documents/DocNest",
  },
};

function validationResult(
  snapshot: AddProjectSnapshot,
  notionRootUrl: string,
): AddProjectSnapshot {
  const normalizedUrl = notionRootUrl.toLowerCase();

  if (normalizedUrl.includes("existing")) {
    return {
      ...snapshot,
      phase: "validationFailure",
      notionRootUrl,
      resolved: undefined,
      failure: {
        kind: "duplicate",
        existingProjectTitle: "Existing Project",
        existingProjectKey: "existing-project",
      },
    };
  }

  if (normalizedUrl.includes("unavailable")) {
    return {
      ...snapshot,
      phase: "validationFailure",
      notionRootUrl,
      resolved: undefined,
      failure: { kind: "unavailableRoot" },
    };
  }

  return {
    ...snapshot,
    phase: "validated",
    notionRootUrl,
    failure: undefined,
    resolved: {
      pageTitle: "Engineering Wiki",
      mirrorFolderName: "engineering-wiki-2_notion-mirror",
    },
  };
}

export function createAddProjectMockService(
  initialSnapshot: AddProjectSnapshot = addProjectMockSnapshot,
): MockFrontendService<AddProjectSnapshot, AddProjectIntent, AddProjectEvent> {
  let snapshot = initialSnapshot;

  return createMockFrontendService<AddProjectSnapshot, AddProjectIntent, AddProjectEvent>({
    initialSnapshot,
    onPerform(intent, control) {
      if (intent.type === "addProject") {
        snapshot = { ...snapshot, phase: "default", notionRootUrl: "", resolved: undefined, failure: undefined };
        control.setSnapshot(snapshot);
        control.emit({ type: "snapshotChanged", snapshot });
        return;
      }
      if (intent.type !== "validateRoot") {
        return;
      }

      snapshot = {
        ...snapshot,
        phase: "validating",
        notionRootUrl: intent.notionRootUrl,
        failure: undefined,
        resolved: undefined,
      };
      control.setSnapshot(snapshot);
      control.emit({ type: "snapshotChanged", snapshot });

      snapshot = validationResult(snapshot, intent.notionRootUrl);
      control.setSnapshot(snapshot);
      control.emit({ type: "snapshotChanged", snapshot });
    },
  });
}
