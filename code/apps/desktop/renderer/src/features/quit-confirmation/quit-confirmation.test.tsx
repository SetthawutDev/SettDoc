import { fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderWithFoundation } from "../../test/render";
import { QuitConfirmation } from "./QuitConfirmation";
import { quitConfirmationMockSnapshot } from "./quit-confirmation.mock";

describe("UI-10 Explicit Quit Confirmation", () => {
  it("distinguishes closing the UI from quitting and shows useful active context", () => {
    renderWithFoundation(
      <QuitConfirmation snapshot={quitConfirmationMockSnapshot} onCancel={vi.fn()} onIntent={vi.fn()} />,
    );

    expect(screen.getByRole("dialog", { name: "Quit DocNest?" })).toBeVisible();
    expect(screen.getByText(/Closing the window keeps DocNest available/)).toBeVisible();
    expect(screen.getByText(/Core Engineering Handbook is currently synchronizing/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Continue Syncing in Background" })).toHaveAttribute(
      "data-variant",
      "primary",
    );
    expect(screen.getByRole("button", { name: "Quit and Stop Syncing" })).toHaveAttribute(
      "data-variant",
      "destructive",
    );
  });

  it("routes the two explicit outcomes separately", async () => {
    const user = userEvent.setup();
    const onIntent = vi.fn();
    renderWithFoundation(
      <QuitConfirmation snapshot={quitConfirmationMockSnapshot} onCancel={vi.fn()} onIntent={onIntent} />,
    );

    await user.click(screen.getByRole("button", { name: "Quit and Stop Syncing" }));
    await user.click(screen.getByRole("button", { name: "Continue Syncing in Background" }));
    expect(onIntent).toHaveBeenNthCalledWith(1, { type: "quitAndStopSyncing" });
    expect(onIntent).toHaveBeenNthCalledWith(2, { type: "continueInBackground" });
  });

  it("dismissal changes nothing", async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    const onIntent = vi.fn();
    const { rerender } = renderWithFoundation(
      <QuitConfirmation snapshot={quitConfirmationMockSnapshot} onCancel={onCancel} onIntent={onIntent} />,
    );
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    rerender(
      <QuitConfirmation snapshot={quitConfirmationMockSnapshot} onCancel={onCancel} onIntent={onIntent} />,
    );
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(2);
    expect(onIntent).not.toHaveBeenCalled();
  });

  it("disables repeat choices while stopping or confirming background availability", () => {
    const { rerender } = renderWithFoundation(
      <QuitConfirmation
        snapshot={{ ...quitConfirmationMockSnapshot, phase: "stopping" }}
        onCancel={vi.fn()}
        onIntent={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "Stopping…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Continue Syncing in Background" })).toBeDisabled();

    rerender(
      <QuitConfirmation
        snapshot={{ ...quitConfirmationMockSnapshot, phase: "continuing" }}
        onCancel={vi.fn()}
        onIntent={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "Confirming…" })).toBeDisabled();
  });

  it("keeps the UI open on background failure and confirms availability before close", async () => {
    const user = userEvent.setup();
    const onIntent = vi.fn();
    const { rerender } = renderWithFoundation(
      <QuitConfirmation
        snapshot={{ ...quitConfirmationMockSnapshot, phase: "unableToStart" }}
        onCancel={vi.fn()}
        onIntent={onIntent}
      />,
    );
    expect(screen.getByText("Unable to Start Background Syncing")).toBeVisible();
    expect(screen.getByText(/has not closed/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Try Again" }));
    expect(onIntent).toHaveBeenCalledWith({ type: "retryContinueInBackground" });

    rerender(
      <QuitConfirmation
        snapshot={{ ...quitConfirmationMockSnapshot, phase: "continued" }}
        onCancel={vi.fn()}
        onIntent={vi.fn()}
      />,
    );
    expect(screen.getByText("Background Syncing Available")).toBeVisible();
    expect(screen.getByText("Confirmed")).toBeVisible();
  });
});
