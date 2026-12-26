/*
 * Purpose: Checks dashboard behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { createMockFrontendService } from "../../mocks";
import { renderWithFoundation } from "../../test/render";
import { Dashboard } from "./Dashboard";
import { DashboardController } from "./DashboardController";
import { dashboardMockSnapshot } from "./dashboard.mock";
import type { DashboardIntent, DashboardSnapshot } from "./dashboard.types";

const forbiddenTerms = /\b(?:daemon|worker|localhost|IPC|preload|diagnostics?|Engine)\b/i;

describe("UI-01 Dashboard", () => {
  it("renders primary project information, approved statuses, and actions A–Z", async () => {
    const service = createMockFrontendService<DashboardSnapshot, DashboardIntent, never>({
      initialSnapshot: dashboardMockSnapshot,
    });

    const { container } = renderWithFoundation(<DashboardController service={service} />);

    expect(await screen.findByText("Core Engineering Handbook")).toBeVisible();
    const projectHeadings = screen.getAllByRole("heading", { level: 2 });
    expect(projectHeadings.map((heading) => heading.textContent)).toEqual([
      "Core Engineering Handbook",
      "Design Operations",
      "Marketing Knowledge Base",
    ]);
    expect(screen.getByText("Determining mode…")).toHaveAttribute("data-tone", "active");
    expect(screen.getByText("Synced")).toBeVisible();
    expect(screen.getByText("Failed")).toBeVisible();
    expect(screen.getByRole("button", { name: "Add Project" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Sync All" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Settings" })).toBeVisible();
    expect(screen.getByText("142 / 210")).toBeVisible();
    expect(screen.getByRole("progressbar", { name: "Project progress" })).toHaveAttribute(
      "value",
      "142",
    );
    expect(container).not.toHaveTextContent(forbiddenTerms);
  });

  it("routes approved Dashboard actions through the frontend service", async () => {
    const user = userEvent.setup();
    const service = createMockFrontendService<DashboardSnapshot, DashboardIntent, never>({
      initialSnapshot: dashboardMockSnapshot,
    });
    renderWithFoundation(<DashboardController service={service} />);

    await screen.findByText("Core Engineering Handbook");
    await user.click(screen.getByRole("button", { name: "Add Project" }));
    await user.click(screen.getByRole("button", { name: "Settings" }));
    await user.click(screen.getByRole("button", { name: "Sync All" }));

    const designCard = screen
      .getByRole("heading", { name: "Design Operations" })
      .closest("section");
    expect(designCard).not.toBeNull();
    await user.click(within(designCard as HTMLElement).getByRole("button", { name: "Copy Path" }));
    await user.click(within(designCard as HTMLElement).getByRole("button", { name: "Open Folder" }));
    await user.click(within(designCard as HTMLElement).getByRole("button", { name: "View Details" }));

    await waitFor(() => {
      expect(service.performedIntents).toEqual(
        expect.arrayContaining([
          { type: "addProject" },
          { type: "openSettings" },
          { type: "syncAll" },
          { type: "copyPath", projectKey: "design-operations" },
          { type: "openFolder", projectKey: "design-operations" },
          { type: "openProject", projectKey: "design-operations" },
        ]),
      );
    });
  });

  it("renders the exact empty state without creating onboarding UI", () => {
    const onIntent = vi.fn();
    const { container } = renderWithFoundation(
      <Dashboard
        snapshot={{ ...dashboardMockSnapshot, projects: [] }}
        onIntent={onIntent}
      />,
    );

    expect(screen.getByRole("heading", { name: "No projects yet" })).toBeVisible();
    expect(screen.getAllByRole("button", { name: "Add Project" })).toHaveLength(2);
    expect(container).not.toHaveTextContent(/wizard|onboarding/i);
  });

  it("keeps outcome and operating condition distinct across important states", () => {
    const stateSnapshot: DashboardSnapshot = {
      ...dashboardMockSnapshot,
      projects: [
        {
          key: "conflicted-project",
          title: "Conflicted Project",
          localPath: "~/Documents/DocNest/conflicted-project",
          activity: "idle",
          condition: "normal",
          latestRun: {
            outcome: "success",
            when: "Yesterday at 1:20 PM",
            counts: { successful: 18, skipped: 0, failed: 0 },
          },
        },
        {
          key: "new-project",
          title: "New Project",
          localPath: "~/Documents/DocNest/new-project",
          activity: "idle",
          condition: "normal",
        },
        {
          key: "partial-project",
          title: "Partial Project",
          localPath: "~/Documents/DocNest/partial-project",
          activity: "idle",
          condition: "normal",
          latestRun: {
            outcome: "partialSuccess",
            when: "Today at 10:05 AM",
            counts: { successful: 22, skipped: 2, failed: 1 },
            explanation: "One page could not be updated. Existing local files were retained.",
            retryAvailable: true,
          },
        },
        {
          key: "paused-project",
          title: "Paused Project",
          localPath: "~/Documents/DocNest/paused-project",
          activity: "idle",
          condition: "pausedProject",
          latestRun: {
            outcome: "success",
            when: "Today at 8:30 AM",
            counts: { successful: 34, skipped: 1, failed: 0 },
          },
        },
        {
          key: "storage-project",
          title: "Storage Project",
          localPath: "/Volumes/Team Archive/DocNest/storage-project",
          activity: "idle",
          condition: "storageUnavailable",
          latestRun: {
            outcome: "success",
            when: "Sunday at 4:10 PM",
            counts: { successful: 44, skipped: 0, failed: 0 },
          },
        },
      ],
      storage: "unavailable",
    };

    renderWithFoundation(<Dashboard snapshot={stateSnapshot} onIntent={vi.fn()} />);

    expect(screen.queryByText("Conflict needs attention")).not.toBeInTheDocument();
    expect(screen.getByText(/Latest completed synchronization: Yesterday at 1:20 PM/)).toBeVisible();
    expect(screen.getByText("Not Synced")).toBeVisible();
    expect(screen.getByText("Attention")).toBeVisible();
    expect(screen.getByText("Project paused")).toBeVisible();
    expect(screen.getAllByText("Storage Unavailable").length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Review Conflict" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeVisible();
  });
});
