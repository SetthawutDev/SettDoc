/*
 * Purpose: Checks project sync status behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import { renderWithFoundation } from "../../test/render";
import { Dashboard } from "../dashboard/Dashboard";
import { ProjectDetails } from "../project-details/ProjectDetails";
import { DetailedProgress } from "../detailed-progress/DetailedProgress";
import { mapDesktopDashboardSnapshot } from "../dashboard/dashboard.live";
import { mapDesktopProjectDetailsSnapshot } from "../project-details/project-details.live";
import { mapDetailedProgressSnapshot } from "../detailed-progress/detailed-progress.live";
import type { LatestRun, ProjectActivity, ProjectCondition } from "./project-sync.types";

const success: LatestRun = { outcome: "success", when: "Today", counts: { successful: 56, skipped: 0, failed: 0 } };
const failed: LatestRun = { ...success, outcome: "failed", counts: { successful: 0, skipped: 0, failed: 1 } };
const partial: LatestRun = { ...success, outcome: "partialSuccess", counts: { successful: 55, skipped: 0, failed: 1 } };
interface State {
  activity: ProjectActivity;
  condition: ProjectCondition;
  latestRun?: LatestRun;
  projectPaused?: boolean;
}
type Surface = "Dashboard" | "Project Details" | "Detailed Progress";
function renderSurface(surface: Surface, state: State) {
  const onIntent = vi.fn();
  if (surface === "Dashboard") return renderWithFoundation(<Dashboard snapshot={{
    connection: "connected", storage: "available", background: "paused",
    projects: [{ key: "qa", title: "QA", localPath: "/synthetic/QA", ...state }],
  }} onIntent={onIntent} />);
  if (surface === "Project Details") return renderWithFoundation(<ProjectDetails snapshot={{
    projectKey: "qa", title: "QA", localPath: "/synthetic/QA", notionRootUrl: "https://www.notion.so/qa", tree: [], ...state,
  }} onBack={vi.fn()} onIntent={onIntent} />);
  return renderWithFoundation(<DetailedProgress snapshot={{ projectName: "QA", elapsedTime: "00:01", ...state }} onClose={vi.fn()} onIntent={onIntent} />);
}
const cases: { name: string; state: State; label: string; projectPaused?: boolean }[] = [
  { name: "active sync during global pause", state: { activity: "syncing", condition: "pausedGlobally", latestRun: success }, label: "Determining mode…" },
  { name: "queued run during global pause", state: { activity: "queued", condition: "pausedGlobally", latestRun: failed }, label: "Queued" },
  { name: "canceling during global pause", state: { activity: "canceling", condition: "pausedGlobally", latestRun: success }, label: "Canceling…" },
  { name: "active sync during project pause", state: { activity: "syncing", condition: "pausedProject", latestRun: failed }, label: "Determining mode…", projectPaused: true },
  { name: "56 successful pages during global pause", state: { activity: "idle", condition: "pausedGlobally", latestRun: success }, label: "Synced" },
  { name: "failed run during global pause", state: { activity: "idle", condition: "pausedGlobally", latestRun: failed }, label: "Failed" },
  { name: "partial run during global pause", state: { activity: "idle", condition: "pausedGlobally", latestRun: partial }, label: "Attention" },
  { name: "pending cleanup with zero failed pages", state: { activity: "idle", condition: "pausedGlobally", latestRun: { ...success, outcome: "partialSuccess" } }, label: "Attention" },
  { name: "successful run and project pause", state: { activity: "idle", condition: "pausedProject", latestRun: success }, label: "Synced", projectPaused: true },
  { name: "failed run and project pause", state: { activity: "idle", condition: "pausedProject", latestRun: failed }, label: "Failed", projectPaused: true },
  { name: "successful run with both pauses", state: { activity: "idle", condition: "pausedGlobally", projectPaused: true, latestRun: success }, label: "Synced", projectPaused: true },
  { name: "partial run with both pauses", state: { activity: "idle", condition: "pausedGlobally", projectPaused: true, latestRun: partial }, label: "Attention", projectPaused: true },
  { name: "no previous run during global pause", state: { activity: "idle", condition: "pausedGlobally" }, label: "Not Synced" },
  { name: "no previous run during project pause", state: { activity: "idle", condition: "pausedProject" }, label: "Not Synced", projectPaused: true },
  { name: "inconsistent success with failed pages", state: { activity: "idle", condition: "normal", latestRun: { ...success, counts: { successful: 56, skipped: 0, failed: 1 } } }, label: "Attention" },
  { name: "inconsistent success with unresolved issues", state: { activity: "idle", condition: "pausedGlobally", latestRun: { ...success, issueCount: 1 } }, label: "Attention" },
  { name: "canceled run during global pause", state: { activity: "idle", condition: "pausedGlobally", latestRun: { ...success, outcome: "canceled" } }, label: "Canceled" },
  { name: "active sync with lost connectivity", state: { activity: "syncing", condition: "offline", latestRun: success }, label: "Determining mode…" },
  { name: "active cancellation with unavailable storage", state: { activity: "canceling", condition: "storageUnavailable", latestRun: success }, label: "Canceling…" },
];

describe.each<Surface>(["Dashboard", "Project Details", "Detailed Progress"])("%s synchronization status", surface => {
  it.each(cases)("$name", ({ state, label, projectPaused }) => {
    renderSurface(surface, state);
    expect(screen.getByLabelText(/^Synchronization status:/)).toHaveTextContent(label);
    if (label !== "Synced") expect(screen.getByLabelText(/^Synchronization status:/)).not.toHaveTextContent(/^Synced$/);
    if (projectPaused) expect(screen.getByLabelText(/^Project scheduling:/)).toHaveTextContent("Project paused");
    else expect(screen.queryByLabelText(/^Project scheduling:/)).not.toBeInTheDocument();
    // No historical result panel or summary may contradict the primary badge.
    if (state.latestRun?.outcome === "success" && label === "Attention") {
      expect(screen.queryByText(/^Synced$/)).not.toBeInTheDocument();
      expect(screen.queryByText(/Last sync:.* · Synced ·/)).not.toBeInTheDocument();
    }
  });
});

it.each(["syncing", "idle"] as const)("Dashboard keeps global pause in the background indicator while %s", activity => {
  renderSurface("Dashboard", { activity, condition: "pausedGlobally", latestRun: success });
  const summary = screen.getByRole("region", { name: "Connection and background summary" });
  expect(within(summary).getByText("Paused")).toBeVisible();
  expect(screen.getByLabelText(/^Synchronization status:/)).toHaveTextContent(activity === "syncing" ? "Determining mode…" : "Synced");
  expect(screen.getByRole("button", { name: "Sync" }))[activity === "idle" ? "toBeEnabled" : "toBeDisabled"]();
});

it.each([true, false])("all live adapters preserve project pause independently of global pause: %s", paused => {
  const project: DocNestDesktopProjectDetailsSnapshot = {
    projectKey: "qa", title: "QA", notionRootUrl: "https://www.notion.so/qa", localPath: "/synthetic/QA",
    tree: [], paused, background: "paused", connection: "connected", storage: "available",
  };
  const dashboard = mapDesktopDashboardSnapshot({ ...project, projects: [project] }).projects[0];
  const details = mapDesktopProjectDetailsSnapshot(project);
  const progress = mapDetailedProgressSnapshot(project, { projectKey: "qa", activity: "idle", activeMode: null, latestRun: null });
  for (const snapshot of [dashboard, details, progress]) {
    expect(Boolean(snapshot.projectPaused)).toBe(paused);
    // Preserve the existing control/pause condition; only presentation changes.
    expect(snapshot.condition).toBe("pausedGlobally");
  }
});
