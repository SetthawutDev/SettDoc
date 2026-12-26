/*
 * Purpose: Checks rel03 recovery behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { expect, it, vi } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithFoundation } from "../test/render";
import { SyncIssues, SyncRecovery } from "./SyncIssues";
import { ProjectCard } from "../features/dashboard/ProjectCard";
import { ProjectDetails } from "../features/project-details/ProjectDetails";
import type { LatestRun } from "../features/projects";
import { DashboardController } from "../features/dashboard/DashboardController";
import { createDashboardLiveService } from "../features/dashboard/dashboard.live";
import { Dashboard } from "../features/dashboard/Dashboard";
import { ProjectDetailsController } from "../features/project-details/ProjectDetailsController";
import { createProjectDetailsLiveService } from "../features/project-details/project-details.live";
import { DetailedProgressController } from "../features/detailed-progress/DetailedProgressController";
import { createDetailedProgressLiveService } from "../features/detailed-progress/detailed-progress.live";

const failed: LatestRun = { outcome: "failed", when: "now", counts: { successful: 0, skipped: 0, failed: 0 }, retryAvailable: true };
it.each([
  ["authentication_required", /reconnect Notion/i], ["CREDENTIAL_NOT_FOUND", /reconnect Notion/i],
  ["network_failure", /internet connection/i], ["malformed_response", /unexpected data/i],
  ["rate_limited", /wait/i], ["STORAGE_UNAVAILABLE", /reconnect.*storage/i],
  ["STORAGE_PERMISSION_DENIED", /permission/i], ["STORAGE_WRITE_FAILED", /writable/i],
  ["STORAGE_FULL", /free.*space/i], ["asset_unavailable", /attachment/i],
] as const)("%s gives cause-specific guidance", async (code, text) => {
  renderWithFoundation(<SyncIssues compact run={{ ...failed, issues: [{ kind: "unknown", scope: "run", code }] }} />);
  expect(screen.getByText(text)).toBeVisible();
});
it("authentication recovery uses the Settings action", async () => {
  const onOpenSettings = vi.fn();
  renderWithFoundation(<ProjectCard onIntent={onOpenSettings} project={{ key: "root", title: "Project", localPath: "/unused", activity: "idle", condition: "normal",
    latestRun: { ...failed, issues: [{ kind: "unknown", scope: "run", code: "CREDENTIAL_NOT_FOUND" }] } }} />);
  await userEvent.setup().click(screen.getByRole("button", { name: "Open Settings" }));
  expect(onOpenSettings).toHaveBeenCalledWith({ type: "openSettings" });
});
it.each(["dashboard", "details"] as const)("%s offers Resume when global and project pause are both set", async surface => {
  const onIntent = vi.fn();
  const state = { activity: "idle" as const, condition: "pausedGlobally" as const, projectPaused: true, latestRun: failed };
  renderWithFoundation(surface === "dashboard"
    ? <ProjectCard onIntent={onIntent} project={{ key: "root", title: "Project", localPath: "/unused", ...state }} />
    : <ProjectDetails onBack={vi.fn()} onIntent={onIntent} snapshot={{ projectKey: "root", title: "Project", notionRootUrl: "https://notion.so/root", localPath: "/unused", tree: [], ...state }} />);
  await userEvent.setup().click(screen.getByRole("button", { name: "Resume" }));
  expect(onIntent).toHaveBeenCalledWith(surface === "dashboard" ? { type: "resumeProject", projectKey: "root" } : { type: "resumeProject" });
  expect(screen.getByRole("button", { name: "Retry" })).toBeDisabled();
});

function harness() {
  let project: DocNestDesktopProjectDetailsSnapshot = { projectKey: "root", title: "Project", notionRootUrl: "https://notion.so/root", localPath: "/unused",
    tree: [], paused: false, storage: "available", connection: "connected", background: "paused" };
  let sync: DocNestDesktopSyncSnapshot = { projectKey: "root", activity: "idle", activeMode: null,
    latestRun: { outcome: "canceled", completedAt: "2026-10-01T00:01:00Z", counts: { successful: 2, skipped: 0, failed: 0 }, retryAvailable: true } };
  const api = { getSnapshot: vi.fn(async () => project), perform: vi.fn(async (_key: string, command: DocNestDesktopProjectDetailsCommand) => {
    if (command.type === "setProjectPause") project = { ...project, paused: command.paused };
    return project;
  }) };
  const syncApi = { getSnapshot: vi.fn(async () => sync), perform: vi.fn(async (_command: DocNestDesktopSyncCommand): Promise<DocNestDesktopSyncCommandResult> => sync) };
  const dashboard = { getSnapshot: vi.fn(async (): Promise<DocNestDesktopDashboardSnapshot> => ({ connection: project.connection,
    storage: project.storage, background: project.background, projects: [{ projectKey: "root", title: "Project", localPath: "/unused", paused: project.paused }] })), perform: vi.fn() };
  return { api, syncApi, dashboard,
    setSync(value: DocNestDesktopSyncSnapshot) { sync = value; },
    pauseProject() { project = { ...project, paused: true }; },
  };
}

it.each(["dashboard", "details", "progress"] as const)("%s shows safe rejected-retry guidance once, preserves history, and prevents duplicates", async surface => {
  const h = harness();
  let complete!: (value: DocNestDesktopSyncCommandResult) => void;
  h.syncApi.perform.mockImplementation(() => new Promise(resolve => { complete = resolve; }));
  const service = surface === "dashboard" ? createDashboardLiveService(h.dashboard, h.syncApi)
    : surface === "details" ? createProjectDetailsLiveService("root", h.api, h.syncApi)
    : createDetailedProgressLiveService("root", h.api, h.syncApi);
  renderWithFoundation(surface === "dashboard" ? <DashboardController service={service as ReturnType<typeof createDashboardLiveService>} />
    : surface === "details" ? <ProjectDetailsController service={service as ReturnType<typeof createProjectDetailsLiveService>} onBack={vi.fn()} />
    : <DetailedProgressController service={service as ReturnType<typeof createDetailedProgressLiveService>} onClose={vi.fn()} />);
  const retry = await screen.findByRole("button", { name: "Retry" });
  act(() => { fireEvent.click(retry); fireEvent.click(retry); });
  expect(h.syncApi.perform).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("status")).toHaveAttribute("data-announcement-only", "true");
  await act(async () => { complete({ rejection: { kind: "unknown", code: "NO_RETRY_AVAILABLE" } }); });
  expect(await screen.findByRole("alert")).toHaveTextContent("Start a new Sync from the project.");
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  expect(screen.getByRole("alert")).not.toHaveAttribute("data-announcement-only");
  expect(screen.queryByText(/Sync failed with/)).not.toBeInTheDocument();
  const snapshot = await service.getSnapshot();
  const state = "projects" in snapshot ? snapshot.projects[0] : snapshot;
  expect(state.latestRun?.outcome).toBe("canceled");
  expect(state.latestRun?.counts.failed).toBe(0);
});

it.each(["details", "progress"] as const)("%s exposes the existing Settings navigation for authentication", async surface => {
  const h = harness(), onOpenSettings = vi.fn();
  h.setSync({ projectKey: "root", activity: "idle", activeMode: null, latestRun: { outcome: "failed", counts: failed.counts,
    completedAt: "2026-10-01T00:01:00Z", retryAvailable: true, issues: [{ kind: "unknown", scope: "run", code: "CREDENTIAL_NOT_FOUND" }] } });
  renderWithFoundation(surface === "details" ? <ProjectDetailsController service={createProjectDetailsLiveService("root", h.api, h.syncApi)} onBack={vi.fn()} onOpenSettings={onOpenSettings} />
    : <DetailedProgressController service={createDetailedProgressLiveService("root", h.api, h.syncApi)} onClose={vi.fn()} onOpenSettings={onOpenSettings} />);
  await userEvent.setup().click(await screen.findByRole("button", { name: "Open Settings" }));
  expect(onOpenSettings).toHaveBeenCalledOnce();
  expect(h.syncApi.perform).not.toHaveBeenCalled();
});

it("Progress resumes only the project while global automatic work stays paused", async () => {
  const h = harness(); h.pauseProject();
  renderWithFoundation(<DetailedProgressController service={createDetailedProgressLiveService("root", h.api, h.syncApi)} onClose={vi.fn()} />);
  await userEvent.setup().click(await screen.findByRole("button", { name: "Resume Project" }));
  expect(h.api.perform).toHaveBeenCalledExactlyOnceWith("root", { type: "setProjectPause", paused: false });
  expect(h.syncApi.perform).not.toHaveBeenCalled();
  expect((await h.api.getSnapshot()).background).toBe("paused");
  expect(await screen.findByRole("button", { name: "Retry" })).toBeEnabled();
  expect(screen.getByRole("status")).toBeEmptyDOMElement();
});

it("a rejected retry keeps its safe cause if the recovery snapshot also fails", async () => {
  const h = harness(), service = createDetailedProgressLiveService("root", h.api, h.syncApi);
  await service.getSnapshot();
  h.syncApi.perform.mockResolvedValue({ rejection: { kind: "unknown", code: "STORAGE_BUSY" } });
  h.api.getSnapshot.mockRejectedValueOnce(new Error("PRIVATE snapshot failure"));
  await expect(service.perform({ type: "retryRun" })).rejects.toThrow("Wait for that operation to finish");
});

it.each(["pending", "unavailable"] as const)("%s maintenance has one recovery callout and never rewrites historical issues", status => {
  const run = { ...failed, issues: [{ kind: "cleanup" as const, scope: "maintenance" as const }] };
  const before = JSON.stringify(run);
  const { container } = renderWithFoundation(<SyncRecovery condition="normal" run={run}
    maintenance={{ status, issues: [{ kind: "cleanup", scope: "maintenance" }] }} />);
  expect(container.querySelectorAll(".dn-callout")).toHaveLength(1);
  expect(JSON.stringify(run)).toBe(before);
});

it("a current storage permission failure is explained once with folder recovery", () => {
  const issue: DocNestSyncIssue = { kind: "unknown", scope: "run", code: "STORAGE_PERMISSION_DENIED" };
  const { container } = renderWithFoundation(<SyncRecovery condition="normal" run={{ ...failed, issues: [issue] }} onOpenFolder={vi.fn()}
    maintenance={{ status: "unavailable", issues: [{ ...issue, kind: "cleanup", scope: "maintenance" }] }} />);
  expect(container.querySelectorAll(".dn-callout")).toHaveLength(1);
  expect(screen.getByText(/permission for that folder/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Open Folder" })).toBeEnabled();
  expect(screen.queryByText(/Reconnect the storage/)).not.toBeInTheDocument();
});

it("Dashboard has one storage recovery callout for a configured project", () => {
  const { container } = renderWithFoundation(<Dashboard onIntent={vi.fn()} snapshot={{ connection: "connected", background: "running", storage: "unavailable",
    projects: [{ key: "root", title: "Project", localPath: "/unused", activity: "idle", condition: "storageUnavailable" }] }} />);
  expect(container.querySelectorAll(".dn-callout")).toHaveLength(1);
  expect(screen.getByRole("button", { name: "Open Settings" })).toBeVisible();
});

it("rate-limit guidance offers waiting without an invented deadline or immediate retry instruction", () => {
  renderWithFoundation(<SyncIssues compact run={{ ...failed, issues: [{ kind: "unknown", code: "rate_limited" }] }} />);
  expect(screen.getByText(/Wait before trying again/)).toHaveTextContent("Automatic sync will retry when enabled.");
  expect(screen.queryByText(/retry now|\d+ (seconds|minutes)/i)).not.toBeInTheDocument();
});

it("Sync All reports a rejected project while still requesting the remaining eligible projects", async () => {
  const h = harness();
  const original = await h.dashboard.getSnapshot();
  h.dashboard.getSnapshot.mockResolvedValue({ ...original, projects: [...original.projects, { ...original.projects[0], projectKey: "other" }] });
  h.syncApi.perform.mockImplementation(async command => command.projectKey === "root"
    ? { rejection: { kind: "unknown", code: "PROJECT_NOT_FOUND" } } : h.syncApi.getSnapshot());
  const service = createDashboardLiveService(h.dashboard, h.syncApi);
  await expect(service.perform({ type: "syncAll" })).rejects.toThrow("Return to the Dashboard");
  expect(h.syncApi.perform.mock.calls.map(([command]) => command.projectKey)).toEqual(["root", "other"]);
});

it("current disconnection retains unrelated historical ownership diagnostics", async () => {
  renderWithFoundation(<SyncRecovery condition="offline" run={{ ...failed, counts: { ...failed.counts, failed: 1 },
    issues: [{ kind: "ownership", relativePath: "index.md" }] }} onOpenSettings={vi.fn()} />);
  expect(screen.getByText(/Open Settings to reconnect Notion/)).toBeVisible();
  expect(screen.getByText(/couldn't confirm this is the original managed file/)).toBeVisible();
  await userEvent.setup().click(screen.getByText("Show issue details"));
  expect(screen.getByText("index.md")).toBeVisible();
});
