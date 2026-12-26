/*
 * Purpose: Checks page reveal behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { describe, expect, it, vi } from "vitest";
import { renderWithFoundation } from "../test/render";
import { Dashboard } from "../features/dashboard/Dashboard";
import { dashboardMockSnapshot } from "../features/dashboard/dashboard.mock";
import { DashboardLoading } from "../features/dashboard/DashboardLoading";
import { Settings } from "../features/settings/Settings";
import { settingsMockSnapshot } from "../features/settings/settings.mock";
import { ProjectDetails } from "../features/project-details/ProjectDetails";
import { projectDetailsMockSnapshot } from "../features/project-details/project-details.mock";
import { DetailedProgress } from "../features/detailed-progress/DetailedProgress";
import { detailedProgressMockSnapshot } from "../features/detailed-progress/detailed-progress.mock";
import { AddProject } from "../features/add-project/AddProject";
import { addProjectMockSnapshot } from "../features/add-project/add-project.mock";
import { ChangeStorage } from "../features/change-storage/ChangeStorage";
import { changeStorageMockSnapshot } from "../features/change-storage/change-storage.mock";
import { RemoveProject } from "../features/remove-project/RemoveProject";
import { removeProjectMockSnapshot } from "../features/remove-project/remove-project.mock";
import { QuitConfirmation } from "../features/quit-confirmation/QuitConfirmation";
import { quitConfirmationMockSnapshot } from "../features/quit-confirmation/quit-confirmation.mock";
import { UpdateApproval } from "../features/update-approval/UpdateApproval";
import { updateApprovalMockSnapshot } from "../features/update-approval/update-approval.mock";
import { MenuBarPreview } from "../features/menu-bar/MenuBarPreview";
import { menuBarMockSnapshot } from "../features/menu-bar/menu-bar.mock";

const noop = () => {};
const pages = [
  { name: "Dashboard", render: () => <Dashboard snapshot={{ ...dashboardMockSnapshot }} onIntent={noop} /> },
  { name: "Settings", render: () => <Settings snapshot={{ ...settingsMockSnapshot }} onBack={noop} onIntent={noop} /> },
  { name: "Project Details", render: () => <ProjectDetails snapshot={{ ...projectDetailsMockSnapshot }} onBack={noop} onIntent={noop} /> },
  { name: "Detailed Progress", render: () => <DetailedProgress snapshot={{ ...detailedProgressMockSnapshot }} onClose={noop} onIntent={noop} /> },
  { name: "Add Project", render: () => <AddProject snapshot={{ ...addProjectMockSnapshot }} onCancel={noop} onIntent={noop} /> },
  { name: "Change Storage", render: () => <ChangeStorage snapshot={{ ...changeStorageMockSnapshot }} onCancel={noop} onIntent={noop} /> },
  { name: "Remove Project", render: () => <RemoveProject snapshot={{ ...removeProjectMockSnapshot }} onCancel={noop} onIntent={noop} /> },
  { name: "Quit Confirmation", render: () => <QuitConfirmation snapshot={{ ...quitConfirmationMockSnapshot }} onCancel={noop} onIntent={noop} /> },
  { name: "Update Approval", render: () => <UpdateApproval snapshot={{ ...updateApprovalMockSnapshot }} onIntent={noop} /> },
  { name: "Menu Bar preview", render: () => <MenuBarPreview snapshot={{ ...menuBarMockSnapshot }} onIntent={noop} /> },
];

describe("Shared page content reveal", () => {
  it.each(pages)("$name reveals one stable content surface and leaves navigation outside", ({ render }) => {
    const { container, rerender } = renderWithFoundation(render());
    const surfaces = container.querySelectorAll(".dn-page-reveal");
    expect(surfaces).toHaveLength(1);
    const surface = surfaces[0];
    for (const element of container.querySelectorAll(".dn-main-window-toolbar, .dn-settings-heading, .dn-dialog-shell > h2, .dn-dialog-shell__actions, .dn-detailed-progress__titlebar, .dn-detailed-progress__footer, .dn-menu-bar-preview__system-bar, [role='menuitem']")) {
      expect(element.closest(".dn-page-reveal")).toBeNull();
    }
    rerender(render());
    expect(container.querySelector(".dn-page-reveal")).toBe(surface);
    expect(container.querySelectorAll(".dn-page-reveal")).toHaveLength(1);
  });

  it.each([false, true])("keeps skeletons and loading errors outside the content reveal (error=%s)", error => {
    const { container, rerender } = renderWithFoundation(<DashboardLoading error={error} retry={vi.fn()} />);
    expect(container.querySelector(".dn-page-reveal")).toBeNull();
    rerender(<Settings snapshot={null} loadError={error} onRetry={vi.fn()} onBack={vi.fn()} onIntent={vi.fn()} />);
    expect(container.querySelector(".dn-page-reveal")).toBeNull();
  });
});
