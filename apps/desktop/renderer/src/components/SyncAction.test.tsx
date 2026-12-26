/*
 * Purpose: Checks SyncAction behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { SyncAction } from "./SyncAction";

it.each([
  ["Auto (Recommended)", undefined], ["Incremental", "incremental"],
  ["Refresh Hierarchy", "refresh_hierarchy"], ["Full Sync", "full"],
] as const)("starts %s immediately without retaining a preference", async (label, mode) => {
  const user = userEvent.setup();
  const onSync = vi.fn();
  render(<SyncAction label="Sync" onSync={onSync} />);
  const trigger = screen.getByRole("button", { name: "Choose sync mode" });
  await user.click(trigger);
  expect(trigger).toHaveAttribute("aria-haspopup", "menu");
  expect(trigger).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByRole("menuitem", { name: "Auto (Recommended)" })).toHaveFocus();
  await user.click(screen.getByRole("menuitem", { name: label }));
  expect(onSync).toHaveBeenLastCalledWith(mode);
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  expect(trigger).toHaveFocus();
  await user.click(screen.getByRole("button", { name: "Sync" }));
  expect(onSync).toHaveBeenLastCalledWith();
  await user.click(trigger);
  expect(screen.getByRole("menuitem", { name: "Auto (Recommended)" })).toHaveFocus();
});

it("supports arrows, Home, End, Enter, Space, Escape and Tab with focus restoration", async () => {
  const user = userEvent.setup();
  const onSync = vi.fn();
  render(<><SyncAction label="Sync" onSync={onSync} /><button>Next action</button></>);
  const trigger = screen.getByRole("button", { name: "Choose sync mode" });
  trigger.focus();
  await user.keyboard("{ArrowUp}");
  expect(screen.getByRole("menuitem", { name: "Full Sync" })).toHaveFocus();
  await user.keyboard("{ArrowDown}");
  expect(screen.getByRole("menuitem", { name: "Auto (Recommended)" })).toHaveFocus();
  await user.keyboard("{End}{ArrowUp}");
  expect(screen.getByRole("menuitem", { name: "Refresh Hierarchy" })).toHaveFocus();
  await user.keyboard("{Home}{ArrowDown}{Enter}");
  expect(onSync).toHaveBeenLastCalledWith("incremental");
  expect(trigger).toHaveFocus();
  await user.keyboard("{ArrowDown}{End} ");
  expect(onSync).toHaveBeenLastCalledWith("full");
  await user.keyboard("{ArrowDown}{Escape}");
  expect(trigger).toHaveFocus();
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  await user.keyboard("{ArrowDown}");
  await user.tab();
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Next action" })).toHaveFocus();
  await user.click(trigger);
  await user.tab({ shift: true });
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  expect(trigger).toHaveFocus();
});

it("dismisses outside and disables both controls if availability changes while open", async () => {
  const user = userEvent.setup();
  const onSync = vi.fn();
  const view = render(<SyncAction label="Sync" onSync={onSync} />);
  await user.click(screen.getByRole("button", { name: "Choose sync mode" }));
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Choose sync mode" }));
  view.rerender(<SyncAction label="Sync" disabled unavailableReason="Storage unavailable" onSync={onSync} />);
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  for (const button of screen.getAllByRole("button")) {
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-description", "Storage unavailable");
    fireEvent.click(button);
  }
  expect(onSync).not.toHaveBeenCalled();
  view.rerender(<SyncAction label="Sync" pending onSync={onSync} />);
  for (const button of screen.getAllByRole("button")) expect(button).toBeDisabled();
});

it("keeps Sync All as one automatic action", async () => {
  const user = userEvent.setup();
  const onSync = vi.fn();
  render(<SyncAction label="Sync All" onSync={onSync} />);
  expect(screen.queryByRole("button", { name: "Choose sync mode" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Sync All" }));
  expect(onSync).toHaveBeenCalledExactlyOnceWith();
});
