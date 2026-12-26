/*
 * Purpose: Checks quit confirmation behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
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

    expect(screen.getByRole("dialog", { name: "Quit SettDoc?" })).toBeVisible();
    expect(screen.getByText(/Closing the window keeps SettDoc available/)).toBeVisible();
    expect(screen.getByText(/Core Engineering Handbook is currently synchronizing/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Continue Syncing in Background" })).toHaveAttribute(
      "data-variant",
      "primary",
    );
    expect(screen.getByRole("radio", { name: "Quit and Stop Syncing" })).not.toBeChecked();
  });

  it("selects whole cards without submitting and confirms the selected outcome", async () => {
    const user = userEvent.setup();
    const onIntent = vi.fn();
    renderWithFoundation(
      <QuitConfirmation snapshot={quitConfirmationMockSnapshot} onCancel={vi.fn()} onIntent={onIntent} />,
    );

    const group = screen.getByRole("group", { name: "Choose quit behavior" });
    const continueRadio = screen.getByRole("radio", { name: "Continue Syncing in Background" });
    const quitRadio = screen.getByRole("radio", { name: "Quit and Stop Syncing" });
    expect(group).toBeVisible();
    expect(continueRadio).toBeChecked();
    expect(quitRadio).not.toBeChecked();

    await user.click(screen.getByText("Stop background synchronization and quit SettDoc. Local mirrored files remain intact."));
    expect(quitRadio).toBeChecked();
    expect(onIntent).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Quit and Stop Syncing" })).toHaveAttribute(
      "data-variant",
      "destructive",
    );
    await user.click(screen.getByRole("button", { name: "Quit and Stop Syncing" }));
    expect(onIntent).toHaveBeenLastCalledWith({ type: "quitAndStopSyncing" });

    await user.click(screen.getByText("Close this window after SettDoc confirms background synchronization is available."));
    expect(continueRadio).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Continue Syncing in Background" }));
    expect(onIntent).toHaveBeenLastCalledWith({ type: "continueInBackground" });
    expect(onIntent).toHaveBeenCalledTimes(2);
  });

  it("supports normal keyboard radio navigation", async () => {
    const user = userEvent.setup();
    renderWithFoundation(
      <QuitConfirmation snapshot={quitConfirmationMockSnapshot} onCancel={vi.fn()} onIntent={vi.fn()} />,
    );

    const continueRadio = screen.getByRole("radio", { name: "Continue Syncing in Background" });
    const quitRadio = screen.getByRole("radio", { name: "Quit and Stop Syncing" });
    continueRadio.focus();
    await user.keyboard("{ArrowDown}");
    expect(quitRadio).toBeChecked();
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
    screen.getAllByRole("radio").forEach((radio) => expect(radio).toBeDisabled());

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

    await user.click(screen.getByText("Stop background synchronization and quit SettDoc. Local mirrored files remain intact."));
    expect(screen.getByRole("radio", { name: "Quit and Stop Syncing" })).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Quit and Stop Syncing" }));
    expect(onIntent).toHaveBeenLastCalledWith({ type: "quitAndStopSyncing" });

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
