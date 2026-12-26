/*
 * Purpose: Checks remove project behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { createMockFrontendService } from "../../mocks";
import { renderWithFoundation } from "../../test/render";
import { RemoveProject } from "./RemoveProject";
import { RemoveProjectController } from "./RemoveProjectController";
import { removeProjectMockSnapshot } from "./remove-project.mock";
import type { RemoveProjectIntent, RemoveProjectSnapshot } from "./remove-project.types";

describe("UI-07 Remove Project", () => {
  it("starts with a separate stop-synchronizing confirmation", async () => {
    const service = createMockFrontendService<RemoveProjectSnapshot, RemoveProjectIntent, never>({
      initialSnapshot: removeProjectMockSnapshot,
    });
    renderWithFoundation(<RemoveProjectController service={service} onCancel={vi.fn()} />);

    expect(await screen.findByRole("dialog", { name: "Remove Project?" })).toBeVisible();
    expect(screen.getByText("Core Engineering Handbook")).toBeVisible();
    expect(screen.getByText(/Nothing is deleted from Notion/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Continue" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Delete Local Files" })).not.toBeInTheDocument();
  });

  it("reveals independent keep and delete choices only after Continue", async () => {
    const user = userEvent.setup();
    const service = createRemoveProjectTestService();
    renderWithFoundation(<RemoveProjectController service={service} onCancel={vi.fn()} />);

    await user.click(await screen.findByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("dialog", { name: "Local Files" })).toBeVisible();
    expect(screen.getByRole("group", { name: "Select local mirror action" })).toBeVisible();
    expect(screen.getByRole("radio", { name: "Keep Local Files" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Delete Local Files" })).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Keep Local Files" })).toHaveAttribute(
      "data-variant",
      "primary",
    );
    expect(screen.getByText("Recommended")).toHaveAttribute("data-tone", "active");
    expect(screen.getByText("Recommended")).not.toHaveAttribute("data-tone", "success");
    expect(screen.getByText(/Modified or unmanaged files remain protected/)).toBeVisible();
    expect(screen.getByText(/cannot be undone/)).toBeVisible();
  });

  it("selects whole cards without acting and confirms only the selected local-file choice", async () => {
    const user = userEvent.setup();
    const onIntent = vi.fn();
    const snapshot = { ...removeProjectMockSnapshot, phase: "chooseFiles" as const };
    renderWithFoundation(
      <RemoveProject snapshot={snapshot} onCancel={vi.fn()} onIntent={onIntent} />,
    );

    await user.click(screen.getByText(/Delete files managed by SettDoc/));
    expect(screen.getByRole("radio", { name: "Delete Local Files" })).toBeChecked();
    expect(onIntent).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Delete Local Files" })).toHaveAttribute(
      "data-variant",
      "destructive",
    );
    await user.click(screen.getByRole("button", { name: "Delete Local Files" }));
    expect(onIntent).toHaveBeenCalledOnce();
    expect(onIntent).toHaveBeenLastCalledWith({
      type: "removeProject",
      localFiles: "deleteManaged",
    });

    await user.click(screen.getByText("Keep Local Files", { selector: "h3" }));
    expect(screen.getByRole("radio", { name: "Keep Local Files" })).toBeChecked();
    expect(onIntent).toHaveBeenCalledOnce();
    await user.click(screen.getByRole("button", { name: "Keep Local Files" }));
    expect(onIntent).toHaveBeenNthCalledWith(2, { type: "removeProject", localFiles: "keep" });
  });

  it("supports keyboard navigation within the local-file radio group", async () => {
    const user = userEvent.setup();
    const onIntent = vi.fn();
    renderWithFoundation(
      <RemoveProject
        snapshot={{ ...removeProjectMockSnapshot, phase: "chooseFiles" }}
        onCancel={vi.fn()}
        onIntent={onIntent}
      />,
    );

    screen.getByRole("radio", { name: "Keep Local Files" }).focus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("radio", { name: "Delete Local Files" })).toBeChecked();
    expect(onIntent).not.toHaveBeenCalled();
  });

  it("Cancel and Escape preserve the current state at either step", async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    const { rerender } = renderWithFoundation(
      <RemoveProject snapshot={removeProjectMockSnapshot} onCancel={onCancel} onIntent={vi.fn()} />,
    );

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    rerender(
      <RemoveProject
        snapshot={{ ...removeProjectMockSnapshot, phase: "chooseFiles" }}
        onCancel={onCancel}
        onIntent={vi.fn()}
      />,
    );
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it("disables repeat deletion and communicates completion and safe failure", () => {
    const { rerender } = renderWithFoundation(
      <RemoveProject
        snapshot={{ ...removeProjectMockSnapshot, phase: "deleting" }}
        onCancel={vi.fn()}
        onIntent={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "Deleting…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();

    rerender(
      <RemoveProject
        snapshot={{ ...removeProjectMockSnapshot, phase: "deletedManagedFiles" }}
        onCancel={vi.fn()}
        onIntent={vi.fn()}
      />,
    );
    expect(screen.getByText("Removal Complete")).toBeVisible();
    expect(screen.getByText(/Protected local files/)).toBeVisible();

    rerender(
      <RemoveProject
        snapshot={{ ...removeProjectMockSnapshot, phase: "failure" }}
        onCancel={vi.fn()}
        onIntent={vi.fn()}
      />,
    );
    expect(screen.getByText("Project Was Not Removed")).toBeVisible();
    expect(screen.getByText(/project is still registered/)).toBeVisible();
  });
});

function createRemoveProjectTestService() {
  let snapshot = removeProjectMockSnapshot;
  return createMockFrontendService<RemoveProjectSnapshot, RemoveProjectIntent, { type: "snapshotChanged"; snapshot: RemoveProjectSnapshot }>({
    initialSnapshot: snapshot,
    onPerform(intent, control) {
      if (intent.type === "continue") {
        snapshot = { ...snapshot, phase: "chooseFiles" };
        control.setSnapshot(snapshot);
        control.emit({ type: "snapshotChanged", snapshot });
      }
    },
  });
}
