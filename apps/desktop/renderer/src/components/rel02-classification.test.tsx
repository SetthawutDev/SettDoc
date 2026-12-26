/*
 * Purpose: Checks rel02 classification behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithFoundation } from "../test/render";
import { ProjectCard } from "../features/dashboard/ProjectCard";
import { ProjectDetails } from "../features/project-details/ProjectDetails";
import { DetailedProgress } from "../features/detailed-progress/DetailedProgress";
import { SyncIssues } from "./SyncIssues";
import type { LatestRun } from "../features/projects";

const latestRun: LatestRun = { outcome: "success", when: "2026-10-01T00:01:00Z", counts: { successful: 2, skipped: 1, failed: 0 } };

const cases = (["dashboard", "details", "progress"] as const).flatMap(surface =>
  (["pending", "unavailable"] as const).flatMap(status => [true, false].map(withHistory => ({ surface, status, withHistory }))));
it.each(cases)("$surface presents $status maintenance with history=$withHistory without rewriting page results", ({ surface, status, withHistory }) => {
  const state = { activity: "idle" as const, condition: "normal" as const, ...(withHistory ? { latestRun } : {}),
    maintenance: { status, pendingCount: status === "pending" ? 1 : undefined, issues: [{ kind: "cleanup" as const, scope: "maintenance" as const }] } };
  const shared = { onIntent: vi.fn(), onBack: vi.fn(), onClose: vi.fn() };
  renderWithFoundation(surface === "dashboard"
    ? <ProjectCard {...shared} project={{ key: "root", title: "Project", localPath: "/unused", ...state }} />
    : surface === "details"
      ? <ProjectDetails {...shared} snapshot={{ projectKey: "root", title: "Project", notionRootUrl: "https://notion.so/root", localPath: "/unused", tree: [], ...state }} />
      : <DetailedProgress {...shared} snapshot={{ projectName: "Project", elapsedTime: "00:01", ...state }} />);
  expect(screen.getByLabelText("Synchronization status: Attention")).toBeVisible();
  expect(screen.getByText(status === "pending" ? "Maintenance pending" : "Maintenance status unavailable")).toBeVisible();
  expect(screen.queryByText(/Sync failed|Sync completed with/)).not.toBeInTheDocument();
  if (withHistory) {
    if (surface === "dashboard") expect(screen.getByText(/Latest completed synchronization: (?!Sync)/).closest(".dn-dashboard-card__information")).toHaveTextContent(/0 failed/);
    if (surface === "details") expect(screen.getByText("Synced")).toBeVisible();
    if (surface === "progress") expect(screen.getByLabelText("Final page counts")).toHaveTextContent("0 failed");
  } else expect(screen.queryByText("Synced")).not.toBeInTheDocument();
});

it("a zero-page run-level failure stays visible without claiming an affected page is missing", async () => {
  renderWithFoundation(<SyncIssues run={{ ...latestRun, outcome: "failed", issueCount: 1,
    issues: [{ kind: "unknown", scope: "run", code: "CREDENTIAL_NOT_FOUND" }] }} />);
  expect(screen.getByText("Sync failed with 1 issue")).toBeVisible();
  await userEvent.setup().click(screen.getByText("Show issue details"));
  expect(screen.getByText("Project-level synchronization issue.")).toBeVisible();
  expect(screen.queryByText(/affected page or file is unavailable/)).not.toBeInTheDocument();
});

it("current maintenance does not downgrade a failed run's status or increase its page count", () => {
  renderWithFoundation(<ProjectCard onIntent={vi.fn()} project={{ key: "root", title: "Project", localPath: "/unused",
    activity: "idle", condition: "normal", latestRun: { ...latestRun, outcome: "failed", counts: { successful: 0, skipped: 0, failed: 1 },
      issues: [{ kind: "ownership" }] },
    maintenance: { status: "pending", pendingCount: 1, issues: [{ kind: "cleanup", scope: "maintenance" }] } }} />);
  expect(screen.getByLabelText("Synchronization status: Failed")).toBeVisible();
  expect(screen.getByText("Maintenance pending")).toBeVisible();
  expect(screen.getByText(/Latest completed synchronization: (?!Sync)/).closest(".dn-dashboard-card__information")).toHaveTextContent("1 failed");
});
