/*
 * Purpose: Checks change storage behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderWithFoundation } from "../../test/render";
import { ChangeStorage } from "./ChangeStorage";
import { changeStorageMockSnapshot } from "./change-storage.mock";

describe("UI-08 Change Storage", () => {
  it("shows only the validated current and new destinations with both choices", () => {
    const { container } = renderWithFoundation(
      <ChangeStorage snapshot={changeStorageMockSnapshot} onCancel={vi.fn()} onIntent={vi.fn()} />,
    );

    expect(screen.getByRole("dialog", { name: "Change Main Storage" })).toBeVisible();
    expect(screen.getByText(changeStorageMockSnapshot.currentPath)).toBeVisible();
    expect(screen.getByText(changeStorageMockSnapshot.newPath)).toBeVisible();
    expect(screen.getByRole("group", { name: "Storage migration policy" })).toBeVisible();
    expect(screen.getByRole("radio", { name: "Move Existing Mirrors" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Create Fresh Mirrors" })).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Move Existing Mirrors" })).toBeVisible();
    expect(container).not.toHaveTextContent(/choose folder|finder|per-project/i);
  });

  it("selects whole cards without acting and confirms only the selected strategy", async () => {
    const user = userEvent.setup();
    const onIntent = vi.fn();
    renderWithFoundation(
      <ChangeStorage snapshot={changeStorageMockSnapshot} onCancel={vi.fn()} onIntent={onIntent} />,
    );

    await user.click(screen.getByText(/Create new mirrors in the selected folder/));
    expect(screen.getByRole("radio", { name: "Create Fresh Mirrors" })).toBeChecked();
    expect(onIntent).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Create Fresh Mirrors" }));
    expect(onIntent).toHaveBeenCalledOnce();
    expect(onIntent).toHaveBeenLastCalledWith({ type: "createFreshMirrors" });

    await user.click(screen.getByText("Move Existing Mirrors", { selector: "h3" }));
    expect(screen.getByRole("radio", { name: "Move Existing Mirrors" })).toBeChecked();
    expect(onIntent).toHaveBeenCalledOnce();
    await user.click(screen.getByRole("button", { name: "Move Existing Mirrors" }));
    expect(onIntent).toHaveBeenNthCalledWith(2, { type: "moveExistingMirrors" });
  });

  it("supports keyboard navigation within the storage strategy group", async () => {
    const user = userEvent.setup();
    const onIntent = vi.fn();
    renderWithFoundation(
      <ChangeStorage snapshot={changeStorageMockSnapshot} onCancel={vi.fn()} onIntent={onIntent} />,
    );

    screen.getByRole("radio", { name: "Move Existing Mirrors" }).focus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("radio", { name: "Create Fresh Mirrors" })).toBeChecked();
    expect(onIntent).not.toHaveBeenCalled();
  });

  it("coordinates active work and prevents repeat submission or dismissal", () => {
    const onCancel = vi.fn();
    renderWithFoundation(
      <ChangeStorage
        snapshot={{
          ...changeStorageMockSnapshot,
          phase: "moving",
          progress: { kind: "determinate", completed: 2, total: 5 },
        }}
        onCancel={onCancel}
        onIntent={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "Moving…" })).toBeDisabled();
    expect(screen.getByRole("radio", { name: "Move Existing Mirrors" })).toBeDisabled();
    expect(screen.getByRole("radio", { name: "Create Fresh Mirrors" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(screen.getByText("2 / 5")).toBeVisible();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("keeps the original destination active across validation and operation failures", () => {
    const { rerender } = renderWithFoundation(
      <ChangeStorage
        snapshot={{ ...changeStorageMockSnapshot, phase: "invalidDestination" }}
        onCancel={vi.fn()}
        onIntent={vi.fn()}
      />,
    );
    expect(screen.getByText("New Folder Unavailable")).toBeVisible();
    expect(screen.getByText(/original destination remains active/i)).toBeVisible();
    expect(screen.getByRole("radio", { name: "Move Existing Mirrors" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Create Fresh Mirrors" })).toBeDisabled();

    rerender(
      <ChangeStorage
        snapshot={{ ...changeStorageMockSnapshot, phase: "failure" }}
        onCancel={vi.fn()}
        onIntent={vi.fn()}
      />,
    );
    expect(screen.getByText("Storage Location Was Not Changed")).toBeVisible();
    expect(screen.getByText(/original destination remains active/i)).toBeVisible();
  });

  it("handles an unavailable original volume and success without recreating paths", () => {
    const { rerender } = renderWithFoundation(
      <ChangeStorage
        snapshot={{ ...changeStorageMockSnapshot, phase: "originalUnavailable" }}
        onCancel={vi.fn()}
        onIntent={vi.fn()}
      />,
    );
    expect(screen.getByText("Original Volume Unavailable")).toBeVisible();
    expect(screen.getByRole("radio", { name: "Move Existing Mirrors" })).toBeDisabled();
    expect(screen.getByRole("radio", { name: "Create Fresh Mirrors" })).toBeChecked();
    expect(screen.getByRole("button", { name: "Create Fresh Mirrors" })).toBeEnabled();

    rerender(
      <ChangeStorage
        snapshot={{ ...changeStorageMockSnapshot, phase: "moved" }}
        onCancel={vi.fn()}
        onIntent={vi.fn()}
      />,
    );
    expect(screen.getByText("Main Storage Updated")).toBeVisible();
    expect(screen.getByText(/Existing mirrors are now/)).toBeVisible();
  });
});

it("reconstructed recovery state blocks migration and avoids claiming a writable or uncommitted pool", () => {
  renderWithFoundation(
    <ChangeStorage snapshot={{ ...changeStorageMockSnapshot, phase: "failure", recoveryRequired: true }} onCancel={vi.fn()} onIntent={vi.fn()} />,
  );
  expect(screen.getByText("Storage Recovery Required")).toBeVisible();
  expect(screen.getByText(/could not be safely reconciled/)).toBeVisible();
  expect(screen.getByText("Original main folder")).toBeVisible();
  expect(screen.getByText("Migration destination")).toBeVisible();
  expect(screen.queryByText("Validated & Writable")).not.toBeInTheDocument();
  expect(screen.queryByText(/original destination remains active/i)).not.toBeInTheDocument();
  expect(screen.getByRole("radio", { name: "Move Existing Mirrors" })).toBeDisabled();
  expect(screen.getByRole("radio", { name: "Create Fresh Mirrors" })).toBeDisabled();
});
