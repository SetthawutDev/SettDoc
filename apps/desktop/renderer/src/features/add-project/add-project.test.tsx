/*
 * Purpose: Checks add project behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { DocNestApp } from "../../app/DocNestApp";
import { renderWithFoundation } from "../../test/render";
import { createAddProjectLiveService } from "./add-project.live";
import { AddProject } from "./AddProject";
import { AddProjectController } from "./AddProjectController";
import {
  addProjectMockSnapshot,
  createAddProjectMockService,
} from "./add-project.mock";
import type {
  AddProjectFailureKind,
  AddProjectSnapshot,
} from "./add-project.types";

const forbiddenTerms = /\b(?:daemon|worker|localhost|IPC|preload|diagnostics?|Engine)\b/i;

describe("UI-04 Add Project", () => {
  it("opens one compact modal over the subordinate Dashboard and cancels cleanly", async () => {
    const user = userEvent.setup();
    const { container } = renderWithFoundation(<DocNestApp />);

    await screen.findByRole("heading", { name: "Core Engineering Handbook" });
    await user.click(screen.getByRole("button", { name: "Add Project" }));

    await screen.findByLabelText("Notion root page URL");
    const dialog = await screen.findByRole("dialog", { name: "Add Project" });
    expect(dialog).toBeVisible();
    expect(screen.getByRole("heading", { name: "Core Engineering Handbook" })).toBeVisible();
    expect(screen.getByLabelText("Notion root page URL")).toBeVisible();
    expect(screen.getByText("~/Documents/DocNest")).toBeVisible();
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
    expect(container).not.toHaveTextContent(forbiddenTerms);

    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByText("Dashboard")).toBeVisible();
  });

  it("validates, confirms the collision-safe folder, and registers the first-sync choice", async () => {
    const user = userEvent.setup();
    const service = createAddProjectMockService();
    const onAdded = vi.fn();
    renderWithFoundation(
      <AddProjectController
        service={service}
        onAdded={onAdded}
        onCancel={vi.fn()}
        onOpenExistingProject={vi.fn()}
        onOpenSettings={vi.fn()}
      />,
    );

    const input = await screen.findByLabelText("Notion root page URL");
    await user.type(input, "https://www.notion.so/engineering-wiki");
    await user.click(screen.getByRole("button", { name: "Continue" }));

    expect(await screen.findByRole("heading", { name: "Ready to Add" })).toBeVisible();
    expect(screen.getByText("Engineering Wiki")).toBeVisible();
    expect(screen.getByText("engineering-wiki-2_notion-mirror")).toBeVisible();
    expect(screen.getByText("~/Documents/DocNest/engineering-wiki-2_notion-mirror")).toBeVisible();
    await user.click(screen.getByRole("radio", { name: /Sync Later/ }));
    await user.click(screen.getByRole("button", { name: "Add Project" }));

    await waitFor(() => {
      expect(service.performedIntents).toEqual([
        {
          type: "validateRoot",
          notionRootUrl: "https://www.notion.so/engineering-wiki",
        },
        {
          type: "addProject",
          notionRootUrl: "https://www.notion.so/engineering-wiki",
          firstSync: "syncLater",
        },
      ]);
      expect(onAdded).toHaveBeenCalledOnce();
    });
  });

  it.each(["duplicate", "destinationUnavailable"] as const)("keeps UI-04 open after late %s and guards registration", async (kind) => {
    const user = userEvent.setup();
    const url = "https://www.notion.so/entered";
    let current: DocNestDesktopAddProjectSnapshot = {
      phase: "validated", notionRootUrl: url, connection: "connected",
      destination: { status: "available", path: "/tmp/mirrors" }, failure: null,
      resolved: { pageTitle: "Project", mirrorFolderName: "project_notion-mirror" },
    };
    let finish!: (snapshot: DocNestDesktopAddProjectSnapshot) => void;
    const api = { getSnapshot: vi.fn(async () => current), perform: vi.fn(() => new Promise<DocNestDesktopAddProjectSnapshot>(resolve => { finish = resolve; })) };
    const onAdded = vi.fn();
    renderWithFoundation(<AddProjectController service={createAddProjectLiveService(api)} onAdded={onAdded} onCancel={vi.fn()} onOpenExistingProject={vi.fn()} onOpenSettings={vi.fn()} />);
    const button = await screen.findByRole("button", { name: "Add Project" });
    expect(screen.getByText("/tmp/mirrors/project_notion-mirror")).toBeVisible();
    await user.dblClick(button);
    expect(api.perform).toHaveBeenCalledOnce();
    expect(button).toBeDisabled();
    current = { ...current, phase: "validationFailure", resolved: null, failure: kind === "destinationUnavailable" ? { kind } : { kind, existingProjectTitle: "Existing", existingProjectKey: "key" } };
    finish(current);
    await screen.findByRole("button", { name: "Validate Again" });
    expect(onAdded).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeVisible();
    expect(screen.getByLabelText("Notion root page URL")).toHaveValue(url);
  });

  it("preserves the entered URL and opens the existing project for a duplicate", async () => {
    const user = userEvent.setup();
    const service = createAddProjectMockService();
    const onOpenExistingProject = vi.fn();
    renderWithFoundation(
      <AddProjectController
        service={service}
        onAdded={vi.fn()}
        onCancel={vi.fn()}
        onOpenExistingProject={onOpenExistingProject}
        onOpenSettings={vi.fn()}
      />,
    );

    const input = await screen.findByLabelText("Notion root page URL");
    await user.type(input, "https://www.notion.so/existing-project");
    await user.click(screen.getByRole("button", { name: "Continue" }));

    expect(await screen.findByText("Project Already Added")).toBeVisible();
    expect(input).toHaveValue("https://www.notion.so/existing-project");
    await user.click(screen.getByRole("button", { name: "Open Existing Project" }));

    await waitFor(() => expect(onOpenExistingProject).toHaveBeenCalledWith("existing-project"));
  });

  it.each([
    ["unavailableRoot", "Notion Page Unavailable"],
  ] as const)("renders actionable %s validation feedback", (kind, title) => {
    const snapshot: AddProjectSnapshot = {
      ...addProjectMockSnapshot,
      phase: "validationFailure",
      notionRootUrl: `https://www.notion.so/${kind}`,
      failure: { kind: kind as AddProjectFailureKind },
    };

    renderWithFoundation(
      <AddProject snapshot={snapshot} onCancel={vi.fn()} onIntent={vi.fn()} />,
    );

    expect(screen.getByText(title)).toBeVisible();
    expect(screen.getByLabelText("Notion root page URL")).toHaveValue(snapshot.notionRootUrl);
    expect(screen.getByRole("button", { name: "Validate Again" })).toBeEnabled();
  });

  it("keeps connection and destination recovery actions independent", async () => {
    const user = userEvent.setup();
    const onIntent = vi.fn();
    const { rerender } = renderWithFoundation(
      <AddProject
        snapshot={{
          ...addProjectMockSnapshot,
          connection: "disconnected",
          destination: { status: "missing" },
        }}
        onCancel={vi.fn()}
        onIntent={onIntent}
      />,
    );

    expect(screen.getByText("Notion Connection Required")).toBeVisible();
    expect(screen.getByText("Choose a Main Folder")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Open Settings" }));
    await user.click(screen.getByRole("button", { name: "Choose Folder" }));
    expect(onIntent).toHaveBeenCalledWith({ type: "openSettings" });
    expect(onIntent).toHaveBeenCalledWith({ type: "chooseDestination" });

    rerender(
      <AddProject
        snapshot={{
          ...addProjectMockSnapshot,
          destination: { status: "unavailable", path: "~/Documents/DocNest" },
        }}
        onCancel={vi.fn()}
        onIntent={onIntent}
      />,
    );
    expect(screen.getByText("Storage Unavailable")).toBeVisible();
    expect(screen.getByText("~/Documents/DocNest")).toBeVisible();
  });

  it("shows validation in progress and makes Cancel a no-change action", async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    const onIntent = vi.fn();
    renderWithFoundation(
      <AddProject
        snapshot={{
          ...addProjectMockSnapshot,
          phase: "validating",
          notionRootUrl: "https://www.notion.so/engineering-wiki",
        }}
        onCancel={onCancel}
        onIntent={onIntent}
      />,
    );

    expect(screen.getByLabelText("Notion root page URL")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Validating…" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onIntent).not.toHaveBeenCalled();
  });
});
