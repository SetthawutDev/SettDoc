/*
 * Purpose: Checks manual sync behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ProjectCard } from "./ProjectCard";
import { ProjectDetails } from "../project-details/ProjectDetails";
import { DetailedProgress } from "../detailed-progress/DetailedProgress";
import { projectDetailsMockSnapshot } from "../project-details/project-details.mock";
import type { LatestRun, ProjectCondition } from "../projects";

const failed: LatestRun = { outcome: "failed", when: "Today", retryAvailable: true,
  counts: { successful: 0, skipped: 0, failed: 1 } };

it.each(["card", "details", "progress"] as const)("allows paused manual actions in %s and preserves restrictions", surface => {
  const onIntent = vi.fn();
  const state = { activity: "idle" as const, condition: "pausedGlobally" as ProjectCondition, latestRun: failed };
  function view(overrides = {}) {
    const snapshot = { ...state, ...overrides };
    if (surface === "card") return <ProjectCard project={{ key: "qa", title: "QA", localPath: "/qa", ...snapshot }} onIntent={onIntent} />;
    if (surface === "details") return <ProjectDetails snapshot={{ ...projectDetailsMockSnapshot, ...snapshot }} onBack={vi.fn()} onIntent={onIntent} />;
    return <DetailedProgress snapshot={{ projectName: "QA", elapsedTime: "00:01", ...snapshot }} onClose={vi.fn()} onIntent={onIntent} />;
  }
  const rendered = render(view());
  const retry = screen.getByRole("button", { name: "Retry" });
  expect(retry).toBeEnabled(); fireEvent.click(retry);
  expect(onIntent).toHaveBeenCalledOnce();
  if (surface === "details") {
    const sync = screen.getByRole("button", { name: "Sync" });
    expect(sync).toBeEnabled(); fireEvent.click(sync);
    expect(screen.queryByText(/automatic work is paused in Settings/)).toBeNull();
  }
  for (const overrides of [{ projectPaused: true }, { condition: "pausedProject" }, { condition: "offline" }, { condition: "storageUnavailable" }]) {
    rendered.rerender(view(overrides));
    const retry = screen.queryByRole("button", { name: "Retry" });
    if (retry) expect(retry).toBeDisabled();
    if (surface === "details") expect(screen.getByRole("button", { name: "Sync" })).toBeDisabled();
  }
});
