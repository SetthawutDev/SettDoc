import { act, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithFoundation } from "../../test/render";
import { ValidationProgress, type ValidationProgressDetails } from "./ValidationProgress";

const details: ValidationProgressDetails = {
  stage: "hierarchy", startedAt: 10_000, pagesChecked: 12, blocksChecked: 87,
  currentPageTitle: "Project plan", projectsChecked: 0, totalProjects: 2, waitingUntil: null,
};

afterEach(() => vi.useRealTimers());

describe("Add Project validation progress", () => {
  it("shows real scan details without inventing a percentage", () => {
    vi.useFakeTimers();
    vi.setSystemTime(15_000);
    renderWithFoundation(<ValidationProgress details={details} />);
    expect(screen.getByRole("progressbar", { name: "Project validation progress" })).not.toHaveAttribute("value");
    expect(screen.getByRole("status")).toHaveTextContent("Scanning project pages");
    expect(screen.getByText("Project plan")).toBeVisible();
    expect(screen.getByText("12")).toBeVisible();
    expect(screen.getByText("87")).toBeVisible();
    expect(screen.getByText("0 / 2")).toBeVisible();
    expect(screen.getByText("5s")).toBeVisible();
  });

  it("counts down a Notion cooldown and restores the current step", () => {
    vi.useFakeTimers();
    vi.setSystemTime(15_000);
    const { unmount } = renderWithFoundation(<ValidationProgress details={{ ...details, stage: "overlap", waitingUntil: 18_000 }} />);
    expect(screen.getByRole("status")).toHaveTextContent("Notion requested a pause");
    expect(screen.getByText("3s")).toBeVisible();
    act(() => vi.advanceTimersByTime(3000));
    expect(screen.queryByText("Resuming in")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Checking for overlapping projects");
    expect(screen.getByText("8s")).toBeVisible();
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
