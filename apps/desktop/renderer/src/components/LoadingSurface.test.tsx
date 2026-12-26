/*
 * Purpose: Checks LoadingSurface behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithFoundation } from "../test/render";
import { LoadingContent } from "./LoadingSurface";
import { ProjectDetailsController } from "../features/project-details/ProjectDetailsController";
import { AddProjectController } from "../features/add-project/AddProjectController";
import { ChangeStorageController } from "../features/change-storage/ChangeStorageController";
import { RemoveProjectController } from "../features/remove-project/RemoveProject";
import { DetailedProgressController } from "../features/detailed-progress/DetailedProgressController";
import { detailedProgressMockSnapshot } from "../features/detailed-progress/detailed-progress.mock";

function pendingService() {
  return { getSnapshot: vi.fn(() => new Promise<never>(() => {})), perform: vi.fn(async () => {}), subscribe: vi.fn(() => vi.fn()) };
}
const noop = () => {};
const cases = [
  { title: "Add Project", action: "Cancel", dialog: true, render: (close: () => void) => <AddProjectController service={pendingService()} onCancel={close} onAdded={noop} onOpenExistingProject={noop} onOpenSettings={noop} /> },
  { title: "Change Storage", action: "Cancel", dialog: true, render: (close: () => void) => <ChangeStorageController service={pendingService()} onCancel={close} /> },
  { title: "Remove Project", action: "Cancel", dialog: true, render: (close: () => void) => <RemoveProjectController service={pendingService()} onCancel={close} /> },
  { title: "Detailed Progress", action: "Close", dialog: true, render: (close: () => void) => <DetailedProgressController service={pendingService()} onClose={close} /> },
];
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("Refactored loading surfaces", () => {
  it("keeps Project Details in its regular shell with only genuine read feedback", async () => {
    const getSnapshot = vi.fn().mockRejectedValueOnce(new Error("private error")).mockResolvedValue({
      projectKey: "p", title: "Project", notionRootUrl: "https://www.notion.so/p", localPath: "/synthetic/p",
      activity: "idle", condition: "normal", tree: [],
    });
    const close = vi.fn();
    const { container } = renderWithFoundation(<ProjectDetailsController service={{ ...pendingService(), getSnapshot }} onBack={close} />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading Project Details…");
    expect(screen.getByRole("main")).toHaveClass("dn-project-details-content");
    expect(screen.getByRole("main")).toHaveAttribute("aria-busy", "true");
    expect(container.querySelector(".dn-loading-placeholder")).toBeNull();
    expect(container.querySelector(".dn-loading-page")).toBeNull();
    await act(async () => {});
    expect(screen.getByRole("alert")).toHaveTextContent("Project Details could not be loaded. Try again.");
    expect(container).not.toHaveTextContent("private error");
    fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
    await act(async () => {});
    expect(screen.getByRole("heading", { name: "Local mirror" })).toBeVisible();
    expect(vi.getTimerCount()).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: /Back/ }));
    expect(close).toHaveBeenCalledOnce();
  });

  it.each(cases)("$title retains navigation with accessible neutral placeholders", async c => {
    const close = vi.fn();
    const { container } = renderWithFoundation(c.render(close));
    expect(screen.getByRole("status")).toHaveTextContent(`Loading ${c.title.toLowerCase()}…`);
    expect(screen.getByRole("region", { name: `${c.title} content` })).toHaveAttribute("aria-busy", "true");
    expect(container.querySelectorAll(".dn-loading-placeholder")).toHaveLength(2);
    expect(container.querySelector(".dn-loading-placeholders")).toHaveAttribute("aria-hidden", "true");
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    if (c.dialog) expect(screen.getByRole("dialog", { name: c.title })).toBeVisible();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: c.action })));
    expect(close).toHaveBeenCalledOnce();
  });

  it("shows immediate errors and invokes Retry without keeping placeholders", () => {
    const retry = vi.fn();
    const { container } = renderWithFoundation(<LoadingContent title="Project Details" error retry={retry} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Project Details could not be loaded. Try again.");
    expect(container.querySelector(".dn-loading-placeholder")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
    expect(retry).toHaveBeenCalledOnce();
  });

  it("keeps the same progress dialog through failure, Retry, and successful loading", async () => {
    const getSnapshot = vi.fn().mockRejectedValueOnce(new Error("private error")).mockResolvedValue(detailedProgressMockSnapshot);
    const service = { ...pendingService(), getSnapshot };
    const onClose = vi.fn();
    renderWithFoundation(<DetailedProgressController service={service} onClose={onClose} />);
    const dialog = screen.getByRole("dialog", { name: "Detailed Progress" });
    await act(async () => {});
    expect(screen.getByRole("alert")).toHaveTextContent("Detailed Progress could not be loaded. Try again.");
    expect(dialog).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
    expect(screen.getByText("Loading detailed progress…")).toBeVisible();
    await act(async () => {});
    expect(screen.getByRole("dialog", { name: "Detailed Progress" })).toBe(dialog);
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
    expect(dialog.querySelectorAll(".dn-page-reveal")).toHaveLength(1);
    const close = screen.getByRole("button", { name: "Close" });
    close.focus();
    fireEvent.keyDown(close, { key: "Tab" });
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
    expect(service.perform).not.toHaveBeenCalled();
  });
});
