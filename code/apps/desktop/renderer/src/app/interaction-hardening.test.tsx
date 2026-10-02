import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { renderWithFoundation } from "../test/render";
import { DialogShell, Button, SyncAction } from "../components";
import { DashboardController } from "../features/dashboard/DashboardController";
import { createDashboardLiveService } from "../features/dashboard/dashboard.live";
import { SettingsController } from "../features/settings/SettingsController";
import { createSettingsLiveService } from "../features/settings/settings.live";
import { AddProjectController } from "../features/add-project/AddProjectController";
import { createAddProjectLiveService } from "../features/add-project/add-project.live";
import { ConflictResolutionController } from "../features/conflict-resolution/ConflictResolutionController";
import { createConflictResolutionLiveService } from "../features/conflict-resolution/conflict-resolution.live";
import { ChangeStorageController } from "../features/change-storage/ChangeStorageController";
import { createChangeStorageLiveService } from "../features/change-storage/change-storage.live";
import { ProjectDetailsController } from "../features/project-details/ProjectDetailsController";
import { createProjectDetailsLiveService } from "../features/project-details/project-details.live";
import { createRemoveProjectLiveService, RemoveProjectController } from "../features/remove-project";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const project = { projectKey: "root", title: "Test Project", localPath: "/mirror/root", paused: false };
const dashboard: DocNestDesktopDashboardSnapshot = { connection: "connected", background: "running", storage: "available", projects: [project] };
const idle: DocNestDesktopSyncSnapshot = { projectKey: "root", activity: "idle", activeMode: null, latestRun: null };
const details: DocNestDesktopProjectDetailsSnapshot = { ...project, notionRootUrl: "https://www.notion.so/root", tree: [], connection: "connected", background: "running", storage: "available" };
const settings: DocNestDesktopSettingsSnapshot = {
  mainFolderPath: "/mirror", storageAvailable: true, globallyPaused: false, startAtLogin: false,
  appVersion: "1", connectionStatus: "connected", workspaceName: "Workspace", connectionValidation: "idle",
};
const add: DocNestDesktopAddProjectSnapshot = { phase: "default", notionRootUrl: "", connection: "connected", destination: { status: "available", path: "/mirror" }, resolved: null, failure: null };

it("retries a failed initial Dashboard load with safe feedback", async () => {
  const getSnapshot = vi.fn().mockRejectedValueOnce(new Error("private helper stack")).mockResolvedValue({ ...dashboard, projects: [] });
  const service = createDashboardLiveService({ getSnapshot, perform: vi.fn() }, { getSnapshot: async () => idle, perform: vi.fn() });
  const user = userEvent.setup();
  renderWithFoundation(<DashboardController service={service} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Dashboard could not be loaded. Try again.");
  await user.click(screen.getByRole("button", { name: "Try Again" }));
  expect(await screen.findByText("No projects yet")).toBeVisible();
  expect(screen.getByRole("button", { name: "Sync All" })).toHaveAccessibleDescription("Add a project to sync.");
});

it("blocks repeated copy requests, keeps navigation usable and announces success", async () => {
  const operation = deferred<DocNestDesktopDashboardSnapshot>();
  const perform = vi.fn(() => operation.promise);
  const user = userEvent.setup(); const open = vi.fn();
  renderWithFoundation(<DashboardController service={createDashboardLiveService({ getSnapshot: async () => dashboard, perform }, { getSnapshot: async () => idle, perform: vi.fn() })} onOpenProject={open} />);
  await user.click(await screen.findByRole("button", { name: "Copy Path" }));
  expect(screen.getByRole("button", { name: "Copying…" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Copying…" }));
  await user.click(screen.getByRole("button", { name: "View Details" }));
  expect(open).toHaveBeenCalledOnce();
  expect(perform).toHaveBeenCalledOnce();
  await act(async () => operation.resolve(dashboard));
  expect(await screen.findByRole("status")).toHaveTextContent("Path copied.");
});

it("failed sync requests recover authoritative state and expose a safe retry surface", async () => {
  const operation = deferred<DocNestDesktopSyncSnapshot>(); const perform = vi.fn(() => operation.promise);
  const user = userEvent.setup();
  renderWithFoundation(<DashboardController service={createDashboardLiveService({ getSnapshot: async () => dashboard, perform: vi.fn() }, { getSnapshot: async () => idle, perform })} />);
  await user.click(await screen.findByRole("button", { name: "Sync" }));
  expect(screen.getByRole("status")).toHaveTextContent("Start sync…");
  await user.click(screen.getByRole("button", { name: "Sync All" }));
  expect(perform).toHaveBeenCalledOnce();
  await act(async () => operation.reject(new Error("IPC secret native helper")));
  expect(await screen.findByRole("alert")).toHaveTextContent("Start sync could not be completed. Check the current state and try again.");
  expect(screen.getByRole("button", { name: "Sync" })).toBeEnabled();
  expect(screen.queryByText(/IPC secret/)).not.toBeInTheDocument();
});

it.each(["invalid", "transport"])("preserves token input after %s failure and permits recovery with Enter", async (failure) => {
  const gate = deferred<DocNestDesktopSettingsSnapshot>(); const perform = vi.fn(() => gate.promise);
  const user = userEvent.setup();
  renderWithFoundation(<SettingsController service={createSettingsLiveService({ getSnapshot: async () => settings, perform })} onBack={vi.fn()} />);
  const input = await screen.findByLabelText("Replacement token");
  await user.type(input, "test-token{Enter}");
  expect(screen.getByRole("button", { name: "Validating…" })).toBeDisabled();
  expect(input).toHaveValue("test-token");
  expect(screen.getByRole("checkbox", { name: /Start at Login/ })).toBeEnabled();
  await act(async () => failure === "invalid" ? gate.resolve({ ...settings, connectionValidation: "invalidReplacement" }) : gate.reject(new Error("private credential helper")));
  expect(input).toHaveValue("test-token");
  expect(await screen.findByRole("button", { name: "Update Token" })).toBeEnabled();
  if (failure === "invalid") expect(screen.getByText(/Check the token/)).toBeVisible();
  else expect(screen.getByRole("alert")).toHaveTextContent("Validate token could not be completed");
  perform.mockResolvedValue(settings);
  await user.click(input); await user.keyboard("{Enter}");
  await waitFor(() => expect(input).toHaveValue(""));
  expect(perform).toHaveBeenCalledTimes(2);
});

it("independent settings changes show pending state and success while retaining safe controls", async () => {
  const gate = deferred<DocNestDesktopSettingsSnapshot>(); const perform = vi.fn(() => gate.promise);
  const user = userEvent.setup();
  renderWithFoundation(<SettingsController service={createSettingsLiveService({ getSnapshot: async () => settings, perform })} onBack={vi.fn()} />);
  const checkbox = await screen.findByRole("checkbox", { name: /Start at Login/ });
  await user.click(checkbox); await user.click(checkbox);
  expect(checkbox).toBeDisabled();
  expect(screen.getByRole("status")).toHaveTextContent("Save startup setting…");
  expect(screen.getByRole("button", { name: "Copy Path" })).toBeEnabled();
  expect(perform).toHaveBeenCalledOnce();
  await act(async () => gate.resolve({ ...settings, startAtLogin: true }));
  expect(checkbox).toBeChecked();
  expect(screen.getByRole("status")).toHaveTextContent("Startup setting saved.");
});

it("Add Project validates and registers with Enter, blocks duplicates and protects pending registration", async () => {
  const gate = deferred<DocNestDesktopAddProjectSnapshot>();
  let state = add;
  const perform = vi.fn(async (command: DocNestDesktopAddProjectCommand) => {
    if (command.type === "validateRoot") { state = { ...add, notionRootUrl: command.notionRootUrl, phase: "validated", resolved: { pageTitle: "Page", mirrorFolderName: "page" } }; return state; }
    const result = await gate.promise; state = result; return result;
  });
  const cancel = vi.fn(); const added = vi.fn(); const user = userEvent.setup();
  renderWithFoundation(<AddProjectController service={createAddProjectLiveService({ getSnapshot: async () => state, perform })} onCancel={cancel} onAdded={added} onOpenExistingProject={vi.fn()} onOpenSettings={vi.fn()} />);
  const input = await screen.findByLabelText("Notion root page URL");
  expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
  await user.type(input, "https://www.notion.so/page{Enter}");
  await screen.findByRole("button", { name: "Add Project" });
  await user.click(input); await user.keyboard("{Enter}");
  expect(screen.getByRole("button", { name: "Adding…" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
  await user.keyboard("{Escape}");
  expect(cancel).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Adding…" }));
  expect(perform).toHaveBeenCalledTimes(2);
  await act(async () => gate.resolve(add));
  expect(added).toHaveBeenCalledOnce();
});

it("Add Project keeps a rejected validation's URL and exposes field guidance", async () => {
  const user = userEvent.setup();
  const perform = vi.fn().mockRejectedValue(new Error("private exception"));
  renderWithFoundation(<AddProjectController service={createAddProjectLiveService({ getSnapshot: async () => add, perform })} onCancel={vi.fn()} onAdded={vi.fn()} onOpenExistingProject={vi.fn()} onOpenSettings={vi.fn()} />);
  const input = await screen.findByLabelText("Notion root page URL");
  await user.type(input, "https://www.notion.so/page{Enter}");
  expect(await screen.findByRole("alert")).toHaveTextContent("Validate project could not be completed");
  expect(input).toHaveValue("https://www.notion.so/page");
  expect(input).toHaveAccessibleDescription(/Enter a URL to continue/);
  expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled();
});

it("Later is guarded while pending and a failed conflict decision explains recovery", async () => {
  const gate = deferred<{ status: "completed" | "stale" | "unavailable" }>();
  const perform = vi.fn(() => gate.promise); const close = vi.fn(); const user = userEvent.setup();
  const service = createConflictResolutionLiveService("root", { getSnapshot: async () => ({ status: "ready", conflict: { descriptor: "opaque", projectName: "Test Project", fileName: "Page.md", localPath: "/mirror/Page.md" } }), perform }, close);
  renderWithFoundation(<ConflictResolutionController service={service} />);
  await user.click(await screen.findByRole("button", { name: "Later" }));
  await user.keyboard("{Escape}");
  expect(screen.getByRole("button", { name: "Later" })).toBeDisabled();
  expect(perform).toHaveBeenCalledOnce();
  await act(async () => gate.reject(new Error("internal descriptor")));
  expect(await screen.findByText("Conflict Decision Was Not Completed")).toBeVisible();
  expect(close).not.toHaveBeenCalled();
  expect(screen.getByRole("radio", { name: "Keep Local" })).toBeChecked();
  perform.mockResolvedValue({ status: "completed" });
  await user.keyboard("{Escape}");
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
});

it("failed storage cancellation remains on a useful surface and can be retried", async () => {
  const user = userEvent.setup(); const cancel = vi.fn().mockRejectedValueOnce(new Error("native helper")).mockResolvedValue(undefined);
  const state = { currentPath: "/old", newPath: "/new", phase: "choice" } as const;
  renderWithFoundation(<ChangeStorageController service={createChangeStorageLiveService({ getSnapshot: async () => state, perform: vi.fn() }, vi.fn())} onCancel={cancel} />);
  await user.click(await screen.findByRole("button", { name: "Cancel" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Close storage change could not be completed");
  expect(screen.getByRole("dialog")).toBeVisible();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(cancel).toHaveBeenCalledTimes(2));
});

it.each(["keep", "deleteManaged"] as const)("pending removal with %s cannot be dismissed by Escape", async (choice) => {
  const gate = deferred<DocNestDesktopProjectDetailsSnapshot>();
  const perform = vi.fn(() => gate.promise); const cancel = vi.fn(); const user = userEvent.setup();
  renderWithFoundation(<RemoveProjectController service={createRemoveProjectLiveService("root", { getSnapshot: async () => details, perform })} onCancel={cancel} />);
  await user.click(await screen.findByRole("button", { name: "Continue" }));
  if (choice === "deleteManaged") await user.click(screen.getByRole("radio", { name: "Delete Local Files" }));
  await user.click(screen.getByRole("button", { name: choice === "keep" ? "Keep Local Files" : "Delete Local Files" }));
  await user.keyboard("{Escape}");
  expect(cancel).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
  expect(perform).toHaveBeenCalledOnce();
  await act(async () => gate.reject(new Error("internal filesystem details")));
  expect(await screen.findByText("Project Was Not Removed")).toBeVisible();
  expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
});

it("project empty states explain available actions and unavailable sync has an accessible reason", async () => {
  const user = userEvent.setup(); const back = vi.fn();
  renderWithFoundation(<ProjectDetailsController service={createProjectDetailsLiveService("root", { getSnapshot: async () => ({ ...details, storage: "unavailable" }), perform: vi.fn() }, { getSnapshot: async () => idle, perform: vi.fn() })} onBack={back} />);
  expect(await screen.findByText("No completed synchronization yet.")).toBeVisible();
  expect(screen.getByText("Local files will appear after the first sync.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Sync" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Sync" })).toHaveAccessibleDescription(/storage is unavailable/);
  await user.click(screen.getByRole("button", { name: /Back/ })); expect(back).toHaveBeenCalledOnce();
});

it("dialogs receive and contain keyboard focus, restore focus and honor safe Escape", async () => {
  const user = userEvent.setup(); const dismiss = vi.fn();
  const { rerender } = renderWithFoundation(<><Button>Origin</Button><DialogShell open={false} title="Safe dialog"><Button>First</Button></DialogShell></>);
  const origin = screen.getByRole("button", { name: "Origin" }); origin.focus();
  rerender(<><Button>Origin</Button><DialogShell open title="Safe dialog" onDismiss={dismiss}><Button>First</Button><Button>Last</Button></DialogShell></>);
  expect(screen.getByRole("dialog")).toHaveFocus();
  await user.tab(); expect(screen.getByRole("button", { name: "First" })).toHaveFocus();
  await user.tab({ shift: true }); expect(screen.getByRole("button", { name: "Last" })).toHaveFocus();
  await user.tab(); expect(screen.getByRole("button", { name: "First" })).toHaveFocus();
  await user.keyboard("{Escape}"); expect(dismiss).toHaveBeenCalledOnce();
  rerender(<><Button>Origin</Button><DialogShell open={false} title="Safe dialog"><Button>First</Button></DialogShell></>);
  expect(origin).toHaveFocus();
});

it("sync mode chooser supports keyboard focus, arrow navigation and safe Escape", async () => {
  const user = userEvent.setup(); const sync = vi.fn();
  renderWithFoundation(<SyncAction label="Sync" onSync={sync} />);
  const toggle = screen.getByRole("button", { name: "Choose sync mode" });
  toggle.focus(); await user.keyboard("{ArrowDown}");
  expect(within(screen.getByRole("menu")).getByRole("menuitem", { name: /Incremental/ })).toHaveFocus();
  await user.keyboard("{ArrowDown}{Enter}");
  expect(sync).toHaveBeenCalledExactlyOnceWith("refreshHierarchy");
  await user.click(toggle); await user.keyboard("{Escape}");
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  expect(toggle).toHaveFocus();
});

it("invalid URL input stays near its error and never reaches validation", async () => {
  const user = userEvent.setup(); const perform = vi.fn();
  renderWithFoundation(<AddProjectController service={createAddProjectLiveService({ getSnapshot: async () => add, perform })} onCancel={vi.fn()} onAdded={vi.fn()} onOpenExistingProject={vi.fn()} onOpenSettings={vi.fn()} />);
  const input = await screen.findByLabelText("Notion root page URL");
  await user.type(input, "bad-url{Enter}");
  expect(input).toHaveAttribute("aria-invalid", "true");
  expect(input).toHaveAccessibleDescription("Enter a valid URL, then try again.");
  expect(input).toHaveValue("bad-url");
  expect(perform).not.toHaveBeenCalled();
});

it("an unavailable initial conflict offers retry without silently dismissing", async () => {
  const user = userEvent.setup(); const close = vi.fn();
  const getSnapshot = vi.fn<DocNestDesktopConflictsApi["getSnapshot"]>()
    .mockResolvedValueOnce({ status: "unavailable", conflict: null })
    .mockResolvedValue({ status: "ready", conflict: { descriptor: "opaque", projectName: "Project", fileName: "Page.md", localPath: "/mirror/Page.md" } });
  renderWithFoundation(<ConflictResolutionController service={createConflictResolutionLiveService("root", { getSnapshot, perform: vi.fn() }, close)} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Conflict resolution could not be loaded. Try again.");
  expect(close).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Try Again" }));
  expect(await screen.findByRole("button", { name: "Keep Local" })).toBeEnabled();
});

it("uncertain storage work stays protected and permits an authoritative state check", async () => {
  const user = userEvent.setup(); const cancel = vi.fn();
  const state = { currentPath: "/old", newPath: "/new", phase: "choice" } as const;
  const getSnapshot = vi.fn().mockResolvedValueOnce(state).mockRejectedValueOnce(new Error("transport")).mockResolvedValue(state);
  const perform = vi.fn().mockRejectedValue(new Error("transport"));
  renderWithFoundation(<ChangeStorageController service={createChangeStorageLiveService({ getSnapshot, perform }, vi.fn())} onCancel={cancel} />);
  await user.click(await screen.findByRole("button", { name: "Move Existing Mirrors" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Storage change could not be completed");
  await user.keyboard("{Escape}");
  expect(cancel).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Check Storage State" }));
  expect(await screen.findByRole("button", { name: "Move Existing Mirrors" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
});

it("pending Finder reveal guards only the selected file and leaves other tree controls usable", async () => {
  const user = userEvent.setup(); const gate = deferred<DocNestDesktopProjectDetailsSnapshot>();
  const state: DocNestDesktopProjectDetailsSnapshot = { ...details, tree: [
    { key: "one", name: "One.md", kind: "markdown" }, { key: "two", name: "Two.md", kind: "markdown" },
  ] };
  const perform = vi.fn(() => gate.promise);
  renderWithFoundation(<ProjectDetailsController service={createProjectDetailsLiveService("root", { getSnapshot: async () => state, perform }, { getSnapshot: async () => idle, perform: vi.fn() })} onBack={vi.fn()} />);
  const reveal = await screen.findAllByRole("button", { name: "Reveal in Finder" });
  await user.click(reveal[0]); await user.click(reveal[0]);
  expect(reveal[0]).toBeDisabled(); expect(reveal[1]).toBeEnabled();
  expect(perform).toHaveBeenCalledExactlyOnceWith("root", { type: "revealProjectFile", nodeKey: "one" });
  expect(screen.getByRole("status")).toHaveTextContent("Reveal file…");
  await act(async () => gate.resolve(state));
  expect(reveal[0]).toBeEnabled();
});

it("pause completion announces success and resumes through the existing action", async () => {
  const user = userEvent.setup(); let paused = false;
  const current = () => ({ ...dashboard, projects: [{ ...project, paused }] });
  const perform = vi.fn(async (command: DocNestDesktopDashboardCommand) => { if (command.type === "setProjectPause") paused = command.paused; return current(); });
  renderWithFoundation(<DashboardController service={createDashboardLiveService({ getSnapshot: async () => current(), perform }, { getSnapshot: async () => idle, perform: vi.fn() })} />);
  await user.click(await screen.findByRole("button", { name: "Pause" }));
  expect(screen.getByRole("status")).toHaveTextContent("Project paused.");
  await user.click(screen.getByRole("button", { name: "Resume" }));
  expect(screen.getByRole("status")).toHaveTextContent("Project resumed.");
  expect(perform).toHaveBeenCalledTimes(2);
});
