/*
 * Purpose: Checks quit confirmation.live behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { createQuitConfirmationLiveService, LifecycleQuitOverlay } from "./quit-confirmation.live";
import type { QuitConfirmationSnapshot } from "./quit-confirmation.types";
function harness() {
  let snapshot: QuitConfirmationSnapshot | null = null;
  const listeners = new Set<(snapshot: QuitConfirmationSnapshot | null) => void>();
  const publish = (next: QuitConfirmationSnapshot | null) => { snapshot = next; for (const listener of listeners) listener(next); };
  const api: NonNullable<NonNullable<Window["docnest"]>["lifecycle"]> = {
    getSnapshot: vi.fn(async () => snapshot),
    perform: vi.fn(async (command) => {
      publish(command.type === "cancel" || command.type === "continueInBackground" ? null : { phase: "stopping" });
      return snapshot;
    }),
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
  return { api, publish, listeners };
}
describe("production UI-10 lifecycle", () => {
  it("opens only on an explicit native request over the current content, then cancels", async () => {
    const h = harness(); const user = userEvent.setup();
    const view = render(<><div>Current project</div><LifecycleQuitOverlay api={h.api} /></>);
    await waitFor(() => expect(h.api.getSnapshot).toHaveBeenCalled());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    act(() => h.publish({ phase: "awaitingChoice" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText("Current project")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(h.api.perform).toHaveBeenCalledWith({ type: "cancel" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    view.unmount(); expect(h.listeners.size).toBe(0);
  });
  it("routes Continue through the live service and closes only on authoritative null", async () => {
    const h = harness(); const user = userEvent.setup(); render(<LifecycleQuitOverlay api={h.api} />);
    act(() => h.publish({ phase: "awaitingChoice" }));
    await user.click(await screen.findByRole("button", { name: "Continue Syncing in Background" }));
    expect(h.api.perform).toHaveBeenCalledWith({ type: "continueInBackground" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });
  it("renders failed confirmation recovery and sends retry, preserving the main UI", async () => {
    const h = harness(); const user = userEvent.setup(); render(<LifecycleQuitOverlay api={h.api} />);
    act(() => h.publish({ phase: "unableToStart" }));
    expect(await screen.findByText("Unable to Start Background Syncing")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try Again" }));
    expect(h.api.perform).toHaveBeenCalledWith({ type: "retryContinueInBackground" });
  });
  it("sends Quit and Stop Syncing and renders the authoritative stopping state", async () => {
    const h = harness(); const user = userEvent.setup(); render(<LifecycleQuitOverlay api={h.api} />);
    act(() => h.publish({ phase: "awaitingChoice" }));
    await user.click(await screen.findByRole("radio", { name: "Quit and Stop Syncing" }));
    await user.click(screen.getByRole("button", { name: "Quit and Stop Syncing" }));
    expect(h.api.perform).toHaveBeenCalledWith({ type: "quitAndStopSyncing" });
    expect(await screen.findByRole("button", { name: "Stopping…" })).toBeDisabled();
  });
  it("keeps a native request arriving before the initial snapshot resolves", async () => {
    const h = harness(); let resolve!: (snapshot: QuitConfirmationSnapshot | null) => void;
    h.api.getSnapshot = () => new Promise((done) => { resolve = done; });
    render(<LifecycleQuitOverlay api={h.api} />);
    act(() => h.publish({ phase: "awaitingChoice" }));
    await screen.findByRole("dialog");
    await act(async () => { resolve(null); });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
  it("adapter propagates live phase changes and unsubscribes cleanly", async () => {
    const h = harness(); const service = createQuitConfirmationLiveService(h.api, { phase: "awaitingChoice" });
    const listener = vi.fn(); const unsubscribe = service.subscribe(listener);
    h.publish({ phase: "continuing" });
    expect((await service.getSnapshot()).phase).toBe("continuing");
    expect(listener).toHaveBeenCalledWith({ type: "snapshotChanged", snapshot: { phase: "continuing" } });
    unsubscribe(); expect(h.listeners.size).toBe(0);
  });
});
