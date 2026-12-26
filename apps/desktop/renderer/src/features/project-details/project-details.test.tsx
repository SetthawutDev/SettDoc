/*
 * Purpose: Checks project details behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { DocNestApp } from "../../app/DocNestApp";
import { createMockFrontendService } from "../../mocks";
import { renderWithFoundation } from "../../test/render";
import { ProjectDetails } from "./ProjectDetails";
import { ProjectDetailsController } from "./ProjectDetailsController";
import { projectDetailsMockSnapshot } from "./project-details.mock";
import type {
  ProjectDetailsIntent,
  ProjectDetailsSnapshot,
} from "./project-details.types";

const forbiddenTerms = /\b(?:daemon|worker|localhost|IPC|preload|diagnostics?|Engine)\b/i;

describe("UI-02 Project Details", () => {
  it("renders approved project identity, hierarchy, status, progress, and latest counts", async () => {
    const service = createMockFrontendService<ProjectDetailsSnapshot, ProjectDetailsIntent, never>({
      initialSnapshot: projectDetailsMockSnapshot,
    });
    const { container } = renderWithFoundation(
      <ProjectDetailsController service={service} onBack={vi.fn()} />,
    );

    expect(
      await screen.findByRole("heading", { name: "Core Engineering Handbook", level: 1 }),
    ).toBeVisible();
    expect(screen.getByText(projectDetailsMockSnapshot.notionRootUrl)).toBeVisible();
    expect(screen.getByText(projectDetailsMockSnapshot.localPath)).toBeVisible();
    expect(screen.getByText("Determining mode…")).toHaveAttribute("data-tone", "active");
    expect(screen.getByRole("tree", { name: "Local mirror files" })).toBeVisible();
    expect(screen.getByText("Overview.md")).toBeVisible();
    expect(screen.getByText("142 / 210")).toBeVisible();
    expect(screen.getByRole("progressbar", { name: "Project progress" })).toHaveAttribute(
      "value",
      "142",
    );
    expect(screen.getByText("208")).toBeVisible();
    expect(screen.getByText("2")).toBeVisible();
    expect(screen.getAllByText("0").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /Back/ })).toBeVisible();
    expect(screen.getByRole("button", { name: "Sync" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Remove Project…" })).toBeVisible();
    expect(container).not.toHaveTextContent(forbiddenTerms);
  });

  it("routes approved actions through the service while Back stays renderer-local", async () => {
    const user = userEvent.setup();
    const onBack = vi.fn();
    const onRemoveProject = vi.fn();
    const service = createMockFrontendService<ProjectDetailsSnapshot, ProjectDetailsIntent, never>({
      initialSnapshot: {
        ...projectDetailsMockSnapshot,
        activity: "idle",
        progress: undefined,
        cancelable: false,
      },
    });

    renderWithFoundation(<ProjectDetailsController service={service} onBack={onBack} onRemoveProject={onRemoveProject} />);
    await screen.findByRole("heading", { name: "Core Engineering Handbook", level: 1 });

    await user.click(screen.getByRole("button", { name: /Back/ }));
    await user.click(screen.getByRole("button", { name: "Sync" }));
    await user.click(screen.getByRole("button", { name: "Pause" }));
    await user.click(screen.getByRole("button", { name: "Copy Path" }));
    await user.click(screen.getByRole("button", { name: "Open Folder" }));
    await user.click(screen.getAllByRole("button", { name: "Reveal in Finder" })[0]);
    await user.click(screen.getByRole("button", { name: "Remove Project…" }));

    expect(onBack).toHaveBeenCalledOnce();
    await waitFor(() => {
      expect(service.performedIntents).toEqual([
        { type: "syncProject" },
        { type: "pauseProject" },
        { type: "copyPath" },
        { type: "openFolder" },
        { type: "revealFile", nodeKey: "overview" },
      ]);
    });
    expect(onRemoveProject).toHaveBeenCalledOnce();
    expect(onRemoveProject).toHaveBeenCalledWith(projectDetailsMockSnapshot.projectKey);
  });

  it("supports expandable folders without displaying file contents", async () => {
    const user = userEvent.setup();
    const { container } = renderWithFoundation(
      <ProjectDetails snapshot={projectDetailsMockSnapshot} onBack={vi.fn()} onIntent={vi.fn()} />,
    );

    expect(screen.getByText("Overview.md")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Collapse 00 · Start Here" }));
    expect(screen.queryByText("Overview.md")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Expand 00 · Start Here" }));
    expect(screen.getByText("Overview.md")).toBeVisible();
    expect(container).not.toHaveTextContent(/file contents|markdown preview|editor/i);
  });

  it("renders not-synced and indeterminate active states without fabricating progress", () => {
    const { rerender } = renderWithFoundation(
      <ProjectDetails
        snapshot={{
          ...projectDetailsMockSnapshot,
          activity: "idle",
          latestRun: undefined,
          progress: undefined,
          tree: [],
        }}
        onBack={vi.fn()}
        onIntent={vi.fn()}
      />,
    );

    expect(screen.getByText("Not Synced")).toBeVisible();
    expect(screen.getByText("Local files will appear after the first sync.")).toBeVisible();
    expect(screen.getByText("No completed synchronization yet.")).toBeVisible();

    rerender(
      <ProjectDetails
        snapshot={{
          ...projectDetailsMockSnapshot,
          progress: { kind: "indeterminate" },
        }}
        onBack={vi.fn()}
        onIntent={vi.fn()}
      />,
    );

    expect(screen.getByText("Discovering pages…")).toBeVisible();
    expect(screen.getByRole("progressbar", { name: "Project progress" })).not.toHaveAttribute(
      "value",
    );
  });

  it("renders queued, canceling, partial-success, and actionable failure states", async () => {
    const user = userEvent.setup();
    const onIntent = vi.fn();
    const { rerender } = renderWithFoundation(
      <ProjectDetails
        snapshot={{
          ...projectDetailsMockSnapshot,
          activity: "queued",
          progress: undefined,
        }}
        onBack={vi.fn()}
        onIntent={onIntent}
      />,
    );

    expect(screen.getByText("Queued")).toBeVisible();
    expect(screen.getByRole("button", { name: "View Progress" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeVisible();

    rerender(
      <ProjectDetails
        snapshot={{
          ...projectDetailsMockSnapshot,
          activity: "canceling",
          progress: undefined,
        }}
        onBack={vi.fn()}
        onIntent={onIntent}
      />,
    );
    expect(screen.getAllByText("Canceling…").length).toBeGreaterThan(1);

    rerender(
      <ProjectDetails
        snapshot={{
          ...projectDetailsMockSnapshot,
          activity: "idle",
          progress: undefined,
          latestRun: {
            outcome: "partialSuccess",
            when: "Today at 10:05 AM",
            counts: { successful: 22, skipped: 2, failed: 1 },
            explanation: "One page could not be updated. Existing local files were retained.",
          },
        }}
        onBack={vi.fn()}
        onIntent={onIntent}
      />,
    );
    expect(screen.getAllByText("Attention").length).toBeGreaterThan(0);
    expect(screen.getByText("Latest completed synchronization: Sync completed with 1 issue")).toBeVisible();

    rerender(
      <ProjectDetails
        snapshot={{
          ...projectDetailsMockSnapshot,
          activity: "idle",
          progress: undefined,
          latestRun: {
            outcome: "failed",
            when: "Today at 10:15 AM",
            counts: { successful: 20, skipped: 1, failed: 2 },
            explanation: "Two pages could not be updated. Existing local files were retained.",
            retryAvailable: true,
          },
        }}
        onBack={vi.fn()}
        onIntent={onIntent}
      />,
    );
    expect(screen.getAllByText("Failed").length).toBeGreaterThan(0);
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(onIntent).toHaveBeenCalledWith({ type: "retryProject" });
  });

  it.each([
    ["offline", "Offline"],
    ["storageUnavailable", "Storage Unavailable"],
    ["pausedProject", "Project paused"],
  ] as const)("retains valid project information during %s", (condition, label) => {
    renderWithFoundation(
      <ProjectDetails
        snapshot={{
          ...projectDetailsMockSnapshot,
          activity: "idle",
          condition,
          progress: undefined,
        }}
        onBack={vi.fn()}
        onIntent={vi.fn()}
      />,
    );

    expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    expect(screen.getByText(projectDetailsMockSnapshot.localPath)).toBeVisible();
    expect(screen.getByText("Overview.md")).toBeVisible();
    expect(screen.getByText("208")).toBeVisible();
  });

  it("navigates Dashboard to Project Details and Back inside one app shell", async () => {
    const user = userEvent.setup();
    renderWithFoundation(<DocNestApp />);

    const projectHeading = await screen.findByRole("heading", {
      name: "Core Engineering Handbook",
      level: 2,
    });
    const projectCard = projectHeading.closest("section");
    expect(projectCard).not.toBeNull();
    await user.click(
      within(projectCard as HTMLElement).getByRole("button", { name: "View Details" }),
    );

    expect(
      await screen.findByRole("heading", { name: "Core Engineering Handbook", level: 1 }),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: /Back/ }));
    expect(await screen.findByText("Dashboard")).toBeVisible();
  });
});
