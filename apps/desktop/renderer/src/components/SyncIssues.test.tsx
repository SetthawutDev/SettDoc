/*
 * Purpose: Checks SyncIssues behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { expect, it } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SyncIssues } from "./SyncIssues";
import { renderWithFoundation } from "../test/render";
import type { LatestRun } from "../features/projects";
const run: LatestRun = { outcome: "partialSuccess", when: "now", counts: { successful: 3, skipped: 0, failed: 1 },
  issueCount: 1, issues: [{ kind: "ownership", relativePath: "Project/Requirements/index.md" }] };

it("starts with a summary and expands grounded ownership evidence and location", async () => {
  const user = userEvent.setup();
  renderWithFoundation(<SyncIssues run={run} />);
  expect(screen.getByText("Sync completed with 1 issue")).toBeVisible();
  expect(screen.getByText("Project/Requirements/index.md")).not.toBeVisible();
  await user.click(screen.getByText("Show issue details"));
  expect(screen.getByText("Project/Requirements/index.md")).toBeVisible();
  expect(screen.getByText(/couldn't confirm this is the original managed file/)).toBeVisible();
  expect(screen.getByText(/Use Open Folder/)).toBeVisible();
});
it("unknown failure never infers ownership from failed counts", async () => {
  renderWithFoundation(<SyncIssues run={{ ...run, issues: undefined }} />);
  await userEvent.setup().click(screen.getByText("Show issue details"));
  expect(screen.getByText(/Details are unavailable/)).toBeVisible();
  expect(screen.getByText(/affected page or file is unavailable/)).toBeVisible();
  expect(screen.queryByText(/original managed file/)).not.toBeInTheDocument();
});
it.each(["success", "canceled"] as const)("%s has no issue prompt", (outcome) => {
  const { container } = renderWithFoundation(<SyncIssues run={{ ...run, outcome }} />);
  expect(container).not.toHaveTextContent(/issue|ownership/i);
});
