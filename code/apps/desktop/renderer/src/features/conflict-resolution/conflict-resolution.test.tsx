import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { createMockFrontendService } from "../../mocks";
import { renderWithFoundation } from "../../test/render";
import { ConflictResolution } from "./ConflictResolution";
import { ConflictResolutionController } from "./ConflictResolutionController";
import { conflictResolutionMockSnapshot } from "./conflict-resolution.mock";
import type {
  ConflictResolutionIntent,
  ConflictResolutionSnapshot,
} from "./conflict-resolution.types";

const forbiddenTerms = /\b(?:daemon|worker|localhost|IPC|preload|diagnostics?|Engine|diff|merge)\b/i;

describe("UI-06 Conflict Resolution", () => {
  it("shows the affected project and preserved local file with a safe default", async () => {
    const service = createMockFrontendService<ConflictResolutionSnapshot, ConflictResolutionIntent, never>({
      initialSnapshot: conflictResolutionMockSnapshot,
    });
    const { container } = renderWithFoundation(<ConflictResolutionController service={service} />);

    expect(await screen.findByRole("dialog", { name: "Resolve Local Edit" })).toBeVisible();
    expect(screen.getByText("Core Engineering Handbook")).toBeVisible();
    expect(screen.getByText(conflictResolutionMockSnapshot.localPath)).toBeVisible();
    expect(screen.getByText(/Nothing has been overwritten/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Later" })).toBeVisible();
    expect(screen.getByRole("radio", { name: "Keep Local" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Replace with Latest Notion" })).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Keep Local" })).toBeVisible();
    expect(container).not.toHaveTextContent(forbiddenTerms);
  });

  it("selects whole cards without submitting and confirms only the selected resolution", async () => {
    const user = userEvent.setup();
    const onIntent = vi.fn();
    renderWithFoundation(
      <ConflictResolution snapshot={conflictResolutionMockSnapshot} onIntent={onIntent} />,
    );

    await user.click(screen.getByText(/Discard the local edit/));
    expect(screen.getByRole("radio", { name: "Replace with Latest Notion" })).toBeChecked();
    expect(onIntent).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Replace with Latest Notion" })).toHaveAttribute(
      "data-variant",
      "destructive",
    );
    await user.click(screen.getByRole("button", { name: "Replace with Latest Notion" }));
    expect(onIntent).toHaveBeenCalledOnce();
    expect(onIntent).toHaveBeenLastCalledWith({ type: "replaceWithLatest" });

    await user.click(screen.getByText("Keep Local", { selector: "h3" }));
    expect(screen.getByRole("radio", { name: "Keep Local" })).toBeChecked();
    expect(onIntent).toHaveBeenCalledOnce();
    await user.click(screen.getByRole("button", { name: "Keep Local" }));
    expect(onIntent).toHaveBeenNthCalledWith(2, { type: "keepLocal" });
  });

  it("supports keyboard radio navigation and Escape deferral", async () => {
    const user = userEvent.setup();
    const onIntent = vi.fn();
    renderWithFoundation(
      <ConflictResolution snapshot={conflictResolutionMockSnapshot} onIntent={onIntent} />,
    );

    screen.getByRole("radio", { name: "Keep Local" }).focus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("radio", { name: "Replace with Latest Notion" })).toBeChecked();
    expect(onIntent).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onIntent).toHaveBeenCalledWith({ type: "later" });
  });

  it("disables duplicate actions while a decision is being applied", () => {
    renderWithFoundation(
      <ConflictResolution
        snapshot={{ ...conflictResolutionMockSnapshot, phase: "replacing" }}
        onIntent={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "Later" })).toBeDisabled();
    expect(screen.getByRole("radio", { name: "Keep Local" })).toBeDisabled();
    expect(screen.getByRole("radio", { name: "Replace with Latest Notion" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Replacing…" })).toBeDisabled();
  });

  it("keeps local work preserved when replacement is unavailable and offers retry", async () => {
    const user = userEvent.setup();
    const onIntent = vi.fn();
    renderWithFoundation(
      <ConflictResolution
        snapshot={{ ...conflictResolutionMockSnapshot, phase: "replacementUnavailable" }}
        onIntent={onIntent}
      />,
    );

    expect(screen.getByText("Latest Notion Version Unavailable")).toBeVisible();
    expect(screen.getByText(/local file is still preserved/i)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(onIntent).toHaveBeenCalledWith({ type: "retryReplacement" });
  });

  it("updates the mock state after deferring", async () => {
    const user = userEvent.setup();
    const service = createMockFrontendService<ConflictResolutionSnapshot, ConflictResolutionIntent, never>({
      initialSnapshot: conflictResolutionMockSnapshot,
    });
    renderWithFoundation(<ConflictResolutionController service={service} />);

    await user.click(await screen.findByRole("button", { name: "Later" }));
    await waitFor(() => expect(service.performedIntents).toEqual([{ type: "later" }]));
  });
});
