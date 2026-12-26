/*
 * Purpose: Checks useInteraction behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { act, render, renderHook, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useInteraction, actionFeedbackOptions, actionSuccess } from "./useInteraction";
import { ActionFeedback } from "../components/ActionFeedback";

function deferred() {
  let resolve!: () => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

describe("routine action feedback policy", () => {
  it.each(["syncProject", "syncAll", "retryProject", "retryRun", "cancelRun", "pauseProject", "resumeProject", "pauseAll", "resumeAll", "setStartAtLogin"])("keeps %s pending and guarded with announcement-only feedback", async (type) => {
    const gate = deferred(), action = vi.fn(() => gate.promise);
    const { result } = renderHook(useInteraction);
    let request!: Promise<boolean | undefined>;
    act(() => { request = result.current.run(type, "Routine", action, actionSuccess[type], actionFeedbackOptions({ type })); });
    expect(result.current.pending.has(type)).toBe(true);
    expect(result.current.feedback).toEqual({ message: "Routine…", announcementOnly: true });
    await act(async () => { await result.current.run(type, "Routine", action); });
    expect(action).toHaveBeenCalledTimes(1);
    await act(async () => { gate.resolve(); await request; });
    expect(result.current.pending.size).toBe(0);
    expect(result.current.feedback).toBeNull();
  });

  it("keeps a routine IPC error visible and allows retry of its owning action", async () => {
    const { result } = renderHook(useInteraction);
    await act(async () => { await result.current.run("sync", "Start sync", async () => { throw Error("private IPC detail"); }, undefined, actionFeedbackOptions({ type: "syncProject" })); });
    expect(result.current.feedback).toEqual({ error: true, message: "Start sync could not be completed. Check the current state and try again." });
    render(<ActionFeedback feedback={result.current.feedback} />);
    expect(screen.getByRole("alert")).not.toHaveAttribute("data-announcement-only");
    await act(async () => { await result.current.run("sync", "Start sync", async () => {}); });
    expect(result.current.feedback).toBeNull();
  });

  it.each([true, false])("unrelated success (with success message=%s) cannot erase a concurrent error", async (hasSuccess) => {
    const { result } = renderHook(useInteraction);
    const gate = deferred(); let pending!: Promise<boolean | undefined>;
    act(() => { pending = result.current.run("copy", "Copy path", () => gate.promise, hasSuccess ? "Path copied." : undefined); });
    await act(async () => { await result.current.run("sync", "Start sync", async () => { throw Error(); }); });
    const error = result.current.feedback;
    await act(async () => { gate.resolve(); await pending; });
    expect(result.current.feedback).toEqual(error);
    expect(result.current.pending.size).toBe(0);
    await act(async () => { await result.current.run("other", "Save", async () => {}, "Saved."); });
    expect(result.current.feedback).toEqual(error);
  });

  it("an old completion cannot clear another pending action", async () => {
    const { result } = renderHook(useInteraction);
    const first = deferred(), second = deferred(); let a!: Promise<unknown>, b!: Promise<unknown>;
    act(() => {
      a = result.current.run("a", "First", () => first.promise);
      b = result.current.run("b", "Second", () => second.promise);
    });
    await act(async () => { first.resolve(); await a; });
    expect(result.current.feedback?.message).toBe("Second…");
    expect(result.current.pending.has("b")).toBe(true);
    await act(async () => { second.resolve(); await b; });
  });

  it("keeps clipboard confirmation local with no routine success notification", async () => {
    const { result } = renderHook(useInteraction);
    const gate = deferred(); let pending!: Promise<unknown>;
    act(() => { pending = result.current.run("copy", "Copy path", () => gate.promise, actionSuccess.copyPath, actionFeedbackOptions({ type: "copyPath" })); });
    expect(result.current.feedback?.announcementOnly).toBe(true);
    await act(async () => { gate.resolve(); await pending; });
    expect(result.current.feedback).toBeNull();
    for (const type of ["validateToken", "validateRoot", "changeStorageLocation", "moveExistingMirrors", "removeProject"]) {
      expect(actionFeedbackOptions({ type }).announcePendingOnly).toBe(false);
    }
  });

  it("retains accessible status semantics and never hides an error", () => {
    const view = render(<ActionFeedback feedback={{ message: "Start sync…", announcementOnly: true }} />);
    expect(screen.getByRole("status")).toHaveTextContent("Start sync…");
    expect(screen.getByRole("status")).toHaveAttribute("data-announcement-only", "true");
    view.rerender(<ActionFeedback feedback={{ message: "Failed", error: true, announcementOnly: true }} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Failed");
    expect(screen.getByRole("alert")).not.toHaveAttribute("data-announcement-only");
  });
});
