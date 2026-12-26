/*
 * Purpose: Checks update approval behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderWithFoundation } from "../../test/render";
import { UpdateApproval } from "./UpdateApproval";
import { updateApprovalMockSnapshot } from "./update-approval.mock";

const forbiddenTerms = /\b(?:package|signature|feed|channel|daemon|IPC|preload)\b/i;

describe("UI-09 Update Approval", () => {
  it("shows a calm version comparison and requires explicit consent", () => {
    const { container } = renderWithFoundation(
      <UpdateApproval snapshot={updateApprovalMockSnapshot} onIntent={vi.fn()} />,
    );

    expect(screen.getByRole("dialog", { name: "SettDoc Update Available" })).toBeVisible();
    expect(screen.getByText("1.4.2")).toBeVisible();
    expect(screen.getByText("1.5.0")).toBeVisible();
    expect(screen.getByRole("button", { name: "Install Update" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Later" })).toBeVisible();
    expect(container).not.toHaveTextContent(forbiddenTerms);
  });

  it("routes consent and non-destructive deferral separately", async () => {
    const user = userEvent.setup();
    const onIntent = vi.fn();
    renderWithFoundation(<UpdateApproval snapshot={updateApprovalMockSnapshot} onIntent={onIntent} />);

    await user.click(screen.getByRole("button", { name: "Install Update" }));
    await user.click(screen.getByRole("button", { name: "Later" }));
    expect(onIntent).toHaveBeenNthCalledWith(1, { type: "installUpdate" });
    expect(onIntent).toHaveBeenNthCalledWith(2, { type: "later" });
  });

  it("defers on Escape and never interprets dismissal as consent", () => {
    const onIntent = vi.fn();
    renderWithFoundation(<UpdateApproval snapshot={updateApprovalMockSnapshot} onIntent={onIntent} />);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onIntent).toHaveBeenCalledOnce();
    expect(onIntent).toHaveBeenCalledWith({ type: "later" });
  });

  it("shows verification and safe-point waiting with repeat consent disabled", () => {
    const { rerender } = renderWithFoundation(
      <UpdateApproval
        snapshot={{ ...updateApprovalMockSnapshot, phase: "verifying" }}
        onIntent={vi.fn()}
      />,
    );
    expect(screen.getByText("Verifying Update")).toBeVisible();
    expect(screen.getByRole("button", { name: "Verifying…" })).toBeDisabled();

    rerender(
      <UpdateApproval
        snapshot={{ ...updateApprovalMockSnapshot, phase: "waitingForSafePoint" }}
        onIntent={vi.fn()}
      />,
    );
    expect(screen.getByText("Waiting for a Safe Point")).toBeVisible();
    expect(screen.getByRole("button", { name: "Waiting…" })).toBeDisabled();
  });

  it("preserves the installed app and data on failure and offers recovery", async () => {
    const user = userEvent.setup();
    const onIntent = vi.fn();
    const { rerender } = renderWithFoundation(
      <UpdateApproval
        snapshot={{ ...updateApprovalMockSnapshot, phase: "failure" }}
        onIntent={onIntent}
      />,
    );
    expect(screen.getByText("Update Was Not Installed")).toBeVisible();
    expect(screen.getByText(/1.4.2 and your data remain intact/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(onIntent).toHaveBeenCalledWith({ type: "retryUpdate" });

    rerender(
      <UpdateApproval
        snapshot={{ ...updateApprovalMockSnapshot, phase: "handedOff" }}
        onIntent={vi.fn()}
      />,
    );
    expect(screen.getByText("Ready to Install")).toBeVisible();
    expect(screen.getByText("Verified")).toBeVisible();
  });
});
