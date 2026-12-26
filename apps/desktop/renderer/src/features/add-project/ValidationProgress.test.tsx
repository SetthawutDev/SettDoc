/*
 * Purpose: Checks ValidationProgress behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { act, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithFoundation } from "../../test/render";
import { ValidationProgress, type ValidationProgressDetails } from "./ValidationProgress";

const details: ValidationProgressDetails = { stage: "root", waitingUntil: null };
afterEach(() => vi.useRealTimers());

describe("Add Project validation progress", () => {
  it("shows a simple accessible metadata check without scan counters", () => {
    renderWithFoundation(<ValidationProgress details={details} />);
    expect(screen.getByRole("progressbar", { name: "Project validation progress" })).not.toHaveAttribute("value");
    expect(screen.getByRole("status")).toHaveTextContent("Checking the Notion root page");
    expect(screen.queryByText(/Pages checked|Blocks inspected|Existing projects checked|Scanning/)).not.toBeInTheDocument();
  });
  it("handles missing and malformed progress", () => {
    const { rerender } = renderWithFoundation(<ValidationProgress />);
    expect(screen.getByRole("status")).toHaveTextContent("Preparing validation");
    rerender(<ValidationProgress details={{ stage: "unknown" } as unknown as ValidationProgressDetails} />);
    expect(screen.getByRole("status")).toHaveTextContent("Preparing validation");
  });
  it("counts down a Notion cooldown and restores the current step", () => {
    vi.useFakeTimers();
    vi.setSystemTime(15_000);
    const { unmount } = renderWithFoundation(<ValidationProgress details={{ stage: "destination", waitingUntil: 18_000 }} />);
    expect(screen.getByRole("status")).toHaveTextContent("Notion requested a pause");
    expect(screen.getByText("Resuming in 3s")).toBeVisible();
    act(() => vi.advanceTimersByTime(3000));
    expect(screen.queryByText(/Resuming in/)).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Checking the destination folder");
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
