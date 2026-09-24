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
    expect(screen.getByRole("button", { name: "Move Existing Mirrors" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Create Fresh Mirrors" })).toBeVisible();
    expect(container).not.toHaveTextContent(/choose folder|finder|per-project/i);
  });

  it("routes each storage strategy explicitly", async () => {
    const user = userEvent.setup();
    const onIntent = vi.fn();
    renderWithFoundation(
      <ChangeStorage snapshot={changeStorageMockSnapshot} onCancel={vi.fn()} onIntent={onIntent} />,
    );

    await user.click(screen.getByRole("button", { name: "Move Existing Mirrors" }));
    await user.click(screen.getByRole("button", { name: "Create Fresh Mirrors" }));
    expect(onIntent).toHaveBeenNthCalledWith(1, { type: "moveExistingMirrors" });
    expect(onIntent).toHaveBeenNthCalledWith(2, { type: "createFreshMirrors" });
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
    expect(screen.getByRole("button", { name: "Create Fresh Mirrors" })).toBeDisabled();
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
    expect(screen.getByRole("button", { name: "Move Existing Mirrors" })).toBeDisabled();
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
