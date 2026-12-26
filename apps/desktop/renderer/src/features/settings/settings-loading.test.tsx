/*
 * Purpose: Checks settings loading behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithFoundation } from "../../test/render";
import { SettingsController } from "./SettingsController";
import { settingsMockSnapshot } from "./settings.mock";
import type { SettingsService, SettingsSnapshot } from "./settings.types";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function service(getSnapshot: SettingsService["getSnapshot"]): SettingsService {
  return { getSnapshot, perform: vi.fn(), subscribe: vi.fn(() => vi.fn()) };
}
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("Settings pending reads in the regular shell", () => {
  it("keeps the regular Settings heading and Back available without a skeleton page", () => {
    const pending = deferred<SettingsSnapshot>();
    const onBack = vi.fn();
    const { container } = renderWithFoundation(<SettingsController service={service(() => pending.promise)} onBack={onBack} />);
    expect(within(screen.getByRole("banner")).getByText("SettDoc")).toBeVisible();
    expect(within(screen.getByRole("banner")).getByText("Settings")).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("Reading settings…");
    expect(screen.getByRole("main")).toHaveAttribute("aria-busy", "true");
    expect(container.querySelectorAll(".dn-settings-skeleton")).toHaveLength(0);
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(screen.queryByText("Connected")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Back/ }));
    expect(onBack).toHaveBeenCalledOnce();
  });

  it("shows fast settings immediately within the same shell", async () => {
    vi.useFakeTimers();
    const pending = deferred<SettingsSnapshot>();
    const { container } = renderWithFoundation(<SettingsController service={service(() => pending.promise)} onBack={vi.fn()} />);
    await act(async () => pending.resolve(settingsMockSnapshot));

    expect(vi.getTimerCount()).toBe(0);
    expect(screen.getByLabelText("Replacement token")).toBeVisible();
    expect(screen.getByText("Northstar Workspace")).toBeVisible();
    expect(container.querySelector(".dn-settings-skeleton")).toBeNull();
  });

  it("adds no extra delay to a slower load", async () => {
    vi.useFakeTimers();
    const pending = deferred<SettingsSnapshot>();
    renderWithFoundation(<SettingsController service={service(() => pending.promise)} onBack={vi.fn()} />);
    await act(async () => vi.advanceTimersByTime(700));
    expect(screen.getByRole("status")).toHaveTextContent("Reading settings…");
    await act(async () => pending.resolve(settingsMockSnapshot));
    expect(screen.getByLabelText("Replacement token")).toBeVisible();
  });

  it("shows failures immediately, retries, and keeps Back usable", async () => {
    vi.useFakeTimers();
    const first = deferred<SettingsSnapshot>();
    const second = deferred<SettingsSnapshot>();
    const getSnapshot = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const onBack = vi.fn();
    renderWithFoundation(<SettingsController service={service(getSnapshot)} onBack={onBack} />);
    await act(async () => first.reject(new Error("private backend detail")));
    expect(screen.getByRole("alert")).toHaveTextContent("Settings could not be loaded. Try again.");
    expect(screen.queryByText("private backend detail")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Back/ }));
    expect(onBack).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
    expect(screen.getByRole("status")).toHaveTextContent("Reading settings…");
    await act(async () => second.resolve(settingsMockSnapshot));
    expect(screen.getByLabelText("Replacement token")).toBeVisible();
    expect(getSnapshot).toHaveBeenCalledTimes(2);
  });

  it("cleans up the snapshot hook on unmount", () => {
    vi.useFakeTimers();
    const pending = deferred<SettingsSnapshot>();
    const { unmount } = renderWithFoundation(<SettingsController service={service(() => pending.promise)} onBack={vi.fn()} />);
    expect(vi.getTimerCount()).toBe(0);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
