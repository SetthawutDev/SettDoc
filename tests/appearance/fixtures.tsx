import { createRoot } from "react-dom/client";
import "../../code/apps/desktop/renderer/src/styles/theme.css";
import { Dashboard } from "../../code/apps/desktop/renderer/src/features/dashboard/Dashboard";
import { dashboardMockSnapshot } from "../../code/apps/desktop/renderer/src/features/dashboard/dashboard.mock";
import { ProjectDetails } from "../../code/apps/desktop/renderer/src/features/project-details/ProjectDetails";
import { projectDetailsMockSnapshot } from "../../code/apps/desktop/renderer/src/features/project-details/project-details.mock";
import { Settings } from "../../code/apps/desktop/renderer/src/features/settings/Settings";
import { settingsMockSnapshot } from "../../code/apps/desktop/renderer/src/features/settings/settings.mock";
import { AddProject } from "../../code/apps/desktop/renderer/src/features/add-project/AddProject";
import { addProjectMockSnapshot } from "../../code/apps/desktop/renderer/src/features/add-project/add-project.mock";
import { ConflictResolution } from "../../code/apps/desktop/renderer/src/features/conflict-resolution/ConflictResolution";
import { conflictResolutionMockSnapshot } from "../../code/apps/desktop/renderer/src/features/conflict-resolution/conflict-resolution.mock";
import { RemoveProject } from "../../code/apps/desktop/renderer/src/features/remove-project/RemoveProject";
import { removeProjectMockSnapshot } from "../../code/apps/desktop/renderer/src/features/remove-project/remove-project.mock";
import { ChangeStorage } from "../../code/apps/desktop/renderer/src/features/change-storage/ChangeStorage";
import { changeStorageMockSnapshot } from "../../code/apps/desktop/renderer/src/features/change-storage/change-storage.mock";
import { QuitConfirmation } from "../../code/apps/desktop/renderer/src/features/quit-confirmation/QuitConfirmation";
import { quitConfirmationMockSnapshot } from "../../code/apps/desktop/renderer/src/features/quit-confirmation/quit-confirmation.mock";
import { DetailedProgress } from "../../code/apps/desktop/renderer/src/features/detailed-progress/DetailedProgress";
import { detailedProgressMockSnapshot } from "../../code/apps/desktop/renderer/src/features/detailed-progress/detailed-progress.mock";
import { Button, StatusBadge, Callout, ProgressBlock, PathRow } from "../../code/apps/desktop/renderer/src/components";

const noop = () => {};
const longPath = "/Users/Example/" + "Long folder name/".repeat(30) + "project.md";
const surfaces = {
  dashboard: <Dashboard snapshot={dashboardMockSnapshot} onIntent={noop} />,
  "project-details": <ProjectDetails snapshot={{...projectDetailsMockSnapshot, localPath: longPath}} onBack={noop} onIntent={noop} />,
  settings: <Settings snapshot={settingsMockSnapshot} onBack={noop} onIntent={noop} />,
  "add-project": <AddProject snapshot={addProjectMockSnapshot} onCancel={noop} onIntent={noop} />,
  "add-project-validating": <AddProject snapshot={{ ...addProjectMockSnapshot, phase: "validating",
    validationProgress: { stage: "hierarchy", startedAt: Date.now() - 74_000,
      pagesChecked: 42, blocksChecked: 1247, currentPageTitle: "Architecture and implementation plan",
      projectsChecked: 0, totalProjects: 2, waitingUntil: null } }} onCancel={noop} onIntent={noop} />,
  "add-project-cooldown": <AddProject snapshot={{ ...addProjectMockSnapshot, phase: "validating",
    validationProgress: { stage: "overlap", startedAt: Date.now() - 125_000,
      pagesChecked: 57, blocksChecked: 1820, currentPageTitle: "Long page title ".repeat(12),
      projectsChecked: 1, totalProjects: 2, waitingUntil: Date.now() + 30_000 } }} onCancel={noop} onIntent={noop} />,
  "conflict-resolution": <ConflictResolution snapshot={conflictResolutionMockSnapshot} onIntent={noop} />,
  "remove-project": <RemoveProject snapshot={{...removeProjectMockSnapshot, phase: "chooseFiles"}} onCancel={noop} onIntent={noop} />,
  "change-storage": <ChangeStorage snapshot={changeStorageMockSnapshot} onCancel={noop} onIntent={noop} />,
  "quit-confirmation": <QuitConfirmation snapshot={quitConfirmationMockSnapshot} onCancel={noop} onIntent={noop} />,
  "detailed-progress": <DetailedProgress snapshot={detailedProgressMockSnapshot} onClose={noop} onIntent={noop} />,
  foundation: <div className="dn-panel">
    <Button variant="primary">Primary</Button><Button disabled>Disabled</Button><Button variant="destructive">Delete</Button>
    <StatusBadge tone="success">Success</StatusBadge><StatusBadge tone="attention">Partial Success</StatusBadge><StatusBadge tone="error">Failed</StatusBadge><StatusBadge tone="neutral">Paused</StatusBadge>
    <Callout tone="neutral" title="Neutral" message="Paused" /><Callout tone="attention" title="Attention" message="Conflict" /><Callout tone="error" title="Error" message="Failed" />
    <ProgressBlock progress={{kind: "determinate", completed: 2, total: 5}} label="Progress" />
    <PathRow path={longPath} onCopy={noop} onOpen={noop} />
    <label>Text<input defaultValue="Readable" /></label><label>Disabled input<input disabled defaultValue="Unavailable" /></label>
    <label>Check<input type="checkbox" defaultChecked /></label><label>Radio<input type="radio" defaultChecked /></label>
    <label>Select<select><option>Selected</option></select></label>
  </div>,
};
const name = new URLSearchParams(location.search).get("surface") || "foundation";
createRoot(document.getElementById("root")!).render(surfaces[name as keyof typeof surfaces]);
