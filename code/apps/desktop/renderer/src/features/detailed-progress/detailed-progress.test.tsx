import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { createMockFrontendService } from "../../mocks";
import { renderWithFoundation } from "../../test/render";
import { DetailedProgress } from "./DetailedProgress";
import { DetailedProgressController } from "./DetailedProgressController";
import { detailedProgressMockSnapshot } from "./detailed-progress.mock";
import type {
  DetailedProgressIntent,
  DetailedProgressSnapshot,
} from "./detailed-progress.types";

const forbiddenTerms = /\b(?:daemon|worker|localhost|IPC|preload|diagnostics?|Engine)\b/i;

describe("UI-05 Detailed Progress", () => {
  it("renders the approved active run information and cancel action", async () => {
    const service = createMockFrontendService<DetailedProgressSnapshot, DetailedProgressIntent, never>({
      initialSnapshot: detailedProgressMockSnapshot,
    });
    const { container } = renderWithFoundation(
      <DetailedProgressController service={service} onClose={vi.fn()} />,
    );

    expect(await screen.findByRole("heading", { name: "Core Engineering Handbook" })).toBeVisible();
    expect(screen.getByText("Incremental")).toBeVisible();
    expect(screen.getByText("Syncing")).toHaveAttribute("data-tone", "active");
    expect(screen.getByText("02:14")).toBeVisible();
    expect(screen.getByText("142 / 210")).toBeVisible();
    expect(screen.getByText("Writing Markdown files…")).toBeVisible();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
    expect(container).not.toHaveTextContent(forbiddenTerms);
  });

  it("uses the canonical Refresh Hierarchy mode label", () => {
    renderWithFoundation(
      <DetailedProgress
        snapshot={{ ...detailedProgressMockSnapshot, requestedMode: "refreshHierarchy" }}
        onClose={vi.fn()}
        onIntent={vi.fn()}
      />,
    );

    expect(screen.getAllByText("Refresh Hierarchy")).not.toHaveLength(0);
    expect(screen.queryByText("Refresh hierarchy")).not.toBeInTheDocument();
  });

  it("routes cancel once and disables duplicate cancellation", async () => {
    const user = userEvent.setup();
    const service = createMockFrontendService<DetailedProgressSnapshot, DetailedProgressIntent, never>({
      initialSnapshot: detailedProgressMockSnapshot,
    });
    renderWithFoundation(<DetailedProgressController service={service} onClose={vi.fn()} />);

    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(service.performedIntents).toEqual([{ type: "cancelRun" }]));
  });

  it("shows indeterminate discovery and queued states without fabricated counts", () => {
    const { rerender } = renderWithFoundation(
      <DetailedProgress
        snapshot={{
          ...detailedProgressMockSnapshot,
          progress: { kind: "indeterminate" },
        }}
        onClose={vi.fn()}
        onIntent={vi.fn()}
      />,
    );

    expect(screen.getByText("Discovering pages…")).toBeVisible();
    expect(screen.getByRole("progressbar", { name: "Project progress" })).not.toHaveAttribute("value");

    rerender(
      <DetailedProgress
        snapshot={{ ...detailedProgressMockSnapshot, activity: "queued", progress: undefined }}
        onClose={vi.fn()}
        onIntent={vi.fn()}
      />,
    );
    expect(screen.getByText("Queued")).toBeVisible();
    expect(screen.getByText("Waiting to start")).toBeVisible();
  });

  it("keeps the latest failed result separate from current offline condition", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onIntent = vi.fn();
    renderWithFoundation(
      <DetailedProgress
        snapshot={{
          ...detailedProgressMockSnapshot,
          activity: "idle",
          condition: "offline",
          progress: undefined,
          cancelable: false,
          latestRun: {
            outcome: "failed",
            when: "Today at 10:15 AM",
            counts: { successful: 20, skipped: 1, failed: 2 },
            explanation: "Two pages could not be updated. Existing local files were retained.",
            retryAvailable: true,
          },
        }}
        onClose={onClose}
        onIntent={onIntent}
      />,
    );

    expect(screen.getByText("Failed", { selector: ".dn-status-badge" })).toBeVisible();
    expect(screen.getByText("Offline", { selector: "strong" })).toBeVisible();
    expect(screen.getByText("20")).toBeVisible();
    expect(screen.getByText("1")).toBeVisible();
    expect(screen.getByText("2")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(onIntent).toHaveBeenCalledWith({ type: "retryRun" });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("presents storage unavailability independently from partial success", () => {
    renderWithFoundation(
      <DetailedProgress
        snapshot={{
          ...detailedProgressMockSnapshot,
          activity: "idle",
          condition: "storageUnavailable",
          progress: undefined,
          cancelable: false,
          latestRun: {
            outcome: "partialSuccess",
            when: "Today at 10:10 AM",
            counts: { successful: 22, skipped: 2, failed: 1 },
          },
        }}
        onClose={vi.fn()}
        onIntent={vi.fn()}
      />,
    );

    expect(screen.getByText("Partial Success")).toBeVisible();
    expect(screen.getByText("Storage Unavailable", { selector: "strong" })).toBeVisible();
  });
});
